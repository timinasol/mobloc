import { useQuery } from '@tanstack/react-query';

export interface DemoConfig {
  demo: boolean;
  password?: string;
  accounts?: { name: string; email: string; role: string; label: string }[];
  customers?: { phone: string; name: string }[];
}

export function useDemoConfig() {
  return useQuery({
    queryKey: ['config'],
    queryFn: async () => (await fetch('/api/config')).json() as Promise<DemoConfig>,
    staleTime: Infinity,
  });
}
