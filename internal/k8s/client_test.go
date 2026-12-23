package k8s

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

const localTestConfig = `apiVersion: v1
kind: Config
clusters:
- name: test
  cluster: {server: "http://127.0.0.1"}
contexts:
- name: test
  context: {cluster: test, user: test}
current-context: test
users:
- name: test
  user: {}
`

type testConfigSource func(uint) (string, error)

func (f testConfigSource) QueryClusterKubeconfig(id uint) (string, error) {
	return f(id)
}

func testClientManager(t *testing.T, source testConfigSource) *ClientManager {
	t.Helper()
	previous := Manager
	t.Cleanup(func() { Manager = previous })
	InitClientManager(50, 100, source)
	return Manager
}

func TestColdClusterSharesInitialization(t *testing.T) {
	var calls atomic.Int32
	entered, release := make(chan struct{}), make(chan struct{})
	manager := testClientManager(t, func(id uint) (string, error) {
		if id == 1 {
			if calls.Add(1) == 1 {
				close(entered)
			}
			<-release
		}
		return localTestConfig, nil
	})
	var wg sync.WaitGroup
	clients := make([]*ClusterClient, 32)
	for i := range clients {
		wg.Go(func() {
			var err error
			clients[i], err = manager.GetClient(1)
			if err != nil {
				t.Error(err)
			}
		})
	}
	<-entered
	other, err := manager.GetClient(2)
	close(release)
	wg.Wait()
	if err != nil || other == nil || other == clients[0] || calls.Load() != 1 {
		t.Fatalf("expected one independent load per cluster: calls=%d err=%v", calls.Load(), err)
	}
	for _, client := range clients {
		if client == nil || client != clients[0] {
			t.Fatal("concurrent callers should share the initialized client")
		}
	}
}

func TestColdClusterInvalidation(t *testing.T) {
	for _, replace := range []bool{false, true} {
		entered, release := make(chan struct{}), make(chan struct{})
		manager := testClientManager(t, func(uint) (string, error) {
			close(entered)
			<-release
			return localTestConfig, nil
		})
		result := make(chan *ClusterClient, 1)
		go func() {
			client, _ := manager.GetClient(1)
			result <- client
		}()
		<-entered
		if replace {
			if err := manager.RegisterClient(1, []byte(localTestConfig), "new"); err != nil {
				close(release)
				t.Fatal(err)
			}
		} else {
			manager.RemoveClient(1)
		}
		close(release)
		got := <-result
		if replace && (got == nil || got.Namespace != "new") || !replace && got != nil {
			t.Fatal("an obsolete load was published")
		}
	}
}

func TestColdClusterRetriesFailures(t *testing.T) {
	calls := 0
	manager := testClientManager(t, func(uint) (string, error) {
		calls++
		if calls == 1 {
			return "", errors.New("transient")
		}
		return localTestConfig, nil
	})
	if _, err := manager.GetClient(1); err == nil {
		t.Fatal("expected the first lookup to fail")
	}
	if client, err := manager.GetClient(1); client == nil || err != nil {
		t.Fatalf("failed load should not be cached: %v", err)
	}
}
