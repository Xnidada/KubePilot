package ops

import (
	"context"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes"
)

// Keep only the fields needed for the graph, never all Pod specs across pages.
type graphChild struct {
	node     ResourceNode
	selector *metav1.LabelSelector
}

type graphLinks struct {
	sets     map[string][]graphChild
	pods     map[string][]graphChild
	services map[string][]ResourceNode
}

func resourceGraph(ctx context.Context, client kubernetes.Interface, namespace string) ResourceGraph {
	var graph ResourceGraph
	deployments, err := client.AppsV1().Deployments(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return graph
	}
	byNamespace := make(map[string][]*appsv1.Deployment)
	for i := range deployments.Items {
		d := &deployments.Items[i]
		byNamespace[d.Namespace] = append(byNamespace[d.Namespace], d)
	}

	// Assemble in original API order, including the first occurrence of shared Services.
	links := make(map[string]graphLinks)
	for i := range deployments.Items {
		d := &deployments.Items[i]
		ns, ok := links[d.Namespace]
		if !ok {
			ns = namespaceLinks(ctx, client, d.Namespace, byNamespace[d.Namespace])
			links[d.Namespace] = ns
		}
		id := "Deployment/" + d.Namespace + "/" + d.Name
		graph.Nodes = append(graph.Nodes, ResourceNode{
			ID: id, Kind: "Deployment", Name: d.Name, Namespace: d.Namespace,
			Status: fmt.Sprintf("%d/%d", d.Status.ReadyReplicas, int32Value(d.Spec.Replicas)),
		})
		for _, rs := range ns.sets[d.Name] {
			graph.Nodes = append(graph.Nodes, rs.node)
			graph.Edges = append(graph.Edges, ResourceEdge{Source: id, Target: rs.node.ID, Type: "owns"})
			for _, pod := range ns.pods[rs.node.Name] {
				graph.Nodes = append(graph.Nodes, pod.node)
				graph.Edges = append(graph.Edges, ResourceEdge{Source: rs.node.ID, Target: pod.node.ID, Type: "owns"})
			}
		}
		for _, svc := range ns.services[d.Name] {
			graph.Nodes = append(graph.Nodes, svc)
			graph.Edges = append(graph.Edges, ResourceEdge{Source: svc.ID, Target: id, Type: "selects"})
		}
	}
	graph.Nodes = dedupNodes(graph.Nodes)
	graph.Edges = dedupEdges(graph.Edges)
	return graph
}

func namespaceLinks(ctx context.Context, client kubernetes.Interface, namespace string, deps []*appsv1.Deployment) graphLinks {
	owners := make(map[string]*metav1.LabelSelector, len(deps))
	for _, d := range deps {
		owners[d.Name] = d.Spec.Selector
	}
	sets := graphChildren(ctx, owners, func(opts metav1.ListOptions, add addChild) (string, error) {
		list, err := client.AppsV1().ReplicaSets(namespace).List(ctx, opts)
		if err != nil {
			return "", err
		}
		for i := range list.Items {
			rs := &list.Items[i]
			add(&rs.ObjectMeta, graphChild{ResourceNode{
				ID: "ReplicaSet/" + namespace + "/" + rs.Name, Kind: "ReplicaSet", Name: rs.Name, Namespace: namespace,
				Status: fmt.Sprintf("%d/%d", rs.Status.ReadyReplicas, int32Value(rs.Spec.Replicas)),
			}, rs.Spec.Selector})
		}
		return list.Continue, nil
	})

	owners = make(map[string]*metav1.LabelSelector)
	for _, children := range sets {
		for _, rs := range children {
			owners[rs.node.Name] = rs.selector
		}
	}
	pods := graphChildren(ctx, owners, func(opts metav1.ListOptions, add addChild) (string, error) {
		list, err := client.CoreV1().Pods(namespace).List(ctx, opts)
		if err != nil {
			return "", err
		}
		for i := range list.Items {
			pod := &list.Items[i]
			add(&pod.ObjectMeta, graphChild{node: ResourceNode{
				ID: "Pod/" + namespace + "/" + pod.Name, Kind: "Pod", Name: pod.Name, Namespace: namespace,
				Status: string(pod.Status.Phase),
			}})
		}
		return list.Continue, nil
	})
	links := graphLinks{sets: sets, pods: pods}
	services, err := client.CoreV1().Services(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return links
	}

	// A Service may select several deployments. Start with the rarest non-empty
	// label, then verify the entire selector (including empty values).
	type label struct{ key, value string }
	index := make(map[label][]*appsv1.Deployment)
	for _, d := range deps {
		for k, v := range d.Spec.Template.Labels {
			index[label{k, v}] = append(index[label{k, v}], d)
		}
	}
	links.services = make(map[string][]ResourceNode)
	for i := range services.Items {
		s := &services.Items[i]
		if len(s.Spec.Selector) == 0 {
			continue
		}
		candidates := deps
		for k, v := range s.Spec.Selector {
			if matches := index[label{k, v}]; v != "" && len(matches) < len(candidates) {
				candidates = matches
			}
		}
	nextDeployment:
		for _, d := range candidates {
			for k, v := range s.Spec.Selector {
				if d.Spec.Template.Labels[k] != v {
					continue nextDeployment
				}
			}
			links.services[d.Name] = append(links.services[d.Name], ResourceNode{
				ID: "Service/" + namespace + "/" + s.Name, Kind: "Service", Name: s.Name, Namespace: namespace,
				Status: string(s.Spec.Type),
			})
		}
	}
	return links
}

type addChild func(*metav1.ObjectMeta, graphChild)

// One paginated list per kind and namespace. If a bulk read fails, discard
// partial results and fall back to the original selector-scoped requests.
func graphChildren(ctx context.Context, parents map[string]*metav1.LabelSelector, page func(metav1.ListOptions, addChild) (string, error)) map[string][]graphChild {
	selectors := make(map[string]labels.Selector, len(parents))
	for name, spec := range parents {
		if spec == nil {
			continue
		}
		if len(spec.MatchExpressions) == 0 && len(spec.MatchLabels) != 0 {
			// MatchLabels comes from the API server and stays read-only.
			selectors[name] = labels.ValidatedSetSelector(spec.MatchLabels)
		} else if selector, err := metav1.LabelSelectorAsSelector(spec); err == nil && !selector.Empty() {
			selectors[name] = selector
		}
	}
	result := make(map[string][]graphChild)
	read := func(parent, selector string) error {
		opts := metav1.ListOptions{Limit: 500, LabelSelector: selector}
		for {
			next, err := page(opts, func(meta *metav1.ObjectMeta, child graphChild) {
				for _, ref := range meta.OwnerReferences {
					if parent != "" && parent != ref.Name {
						continue
					}
					if sel := selectors[ref.Name]; sel != nil && sel.Matches(labels.Set(meta.Labels)) {
						result[ref.Name] = append(result[ref.Name], child)
					}
				}
			})
			if err != nil || next == "" {
				return err
			}
			opts.Continue = next
		}
	}
	if len(selectors) > 1 {
		if err := read("", ""); err == nil {
			return result
		}
		clear(result)
	}
	for parent, selector := range selectors {
		if ctx.Err() != nil {
			break
		}
		if err := read(parent, selector.String()); err != nil {
			delete(result, parent)
		}
	}
	return result
}
