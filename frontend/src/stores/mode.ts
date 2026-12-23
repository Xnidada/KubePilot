import { create } from 'zustand'
import { useAuthStore } from './auth'

const modeKey = () => `kp-mode-${useAuthStore.getState().user?.id}`
export const useMode = create<{ revision: number; toggle: (expert: boolean) => void }>((set) => ({
  revision: 0,
  toggle: (expert) => {
    localStorage.setItem(modeKey(), expert ? 'expert' : 'simple')
    set((state) => ({ revision: state.revision + 1 }))
  },
}))

export function useExpert() {
  useMode((s) => s.revision)
  const user = useAuthStore((s) => s.user)
  return (
    !user ||
    !useAuthStore.getState().hasPermission('deployments') ||
    localStorage.getItem(modeKey()) === 'expert'
  )
}
