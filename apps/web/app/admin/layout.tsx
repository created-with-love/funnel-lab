import type { ReactNode } from 'react';
import { ServerWakeNotice } from '@/components/auth/server-wake-notice';
import { Providers } from '@/components/providers';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <Providers>
      <ServerWakeNotice />
      {children}
    </Providers>
  );
}
