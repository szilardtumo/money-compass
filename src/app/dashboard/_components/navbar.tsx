import {
  ChartCandlestickIcon,
  ChartColumnIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  PlaneIcon,
  PlugIcon,
  SparklesIcon,
  StoreIcon,
  TagsIcon,
  TrendingUpIcon,
} from 'lucide-react';
import { Suspense } from 'react';

import { AccountSection } from '@/app/dashboard/_components/account-section';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { apiQueries } from '@/server/api/queries';

import { MainCurrencySelect } from './main-currency-select';
import { NavItem } from './nav-item';
import { NavbarShell } from './navbar-shell';

async function NavbarMainCurrency() {
  const [profile, currencies] = await Promise.all([
    apiQueries.profiles.getProfile(),
    apiQueries.currencies.getCurrencies(),
  ]);

  return <MainCurrencySelect mainCurrency={profile.mainCurrency} currencies={currencies} />;
}

export function Navbar() {
  return (
    <NavbarShell>
      <aside className="w-full">
        <div className="flex h-14 items-center justify-center px-2">
          <Suspense fallback={<Skeleton className="w-full h-9" />}>
            <AccountSection />
          </Suspense>
        </div>
        <Separator />
        <nav className="flex flex-col gap-1 p-2">
          <NavItem href="/dashboard" icon={<LayoutDashboardIcon className="size-4 mr-2" />}>
            Dashboard
          </NavItem>
          <NavItem href="/dashboard/net-worth" icon={<TrendingUpIcon className="size-4 mr-2" />}>
            Net worth
          </NavItem>
          <NavItem
            href="/dashboard/investments"
            icon={<ChartCandlestickIcon className="size-4 mr-2" />}
          >
            Investments
          </NavItem>
          <NavItem href="/dashboard/transactions" icon={<HistoryIcon className="size-4 mr-2" />}>
            Transactions
          </NavItem>
          <NavItem href="/dashboard/analytics" icon={<ChartColumnIcon className="size-4 mr-2" />}>
            Analytics
          </NavItem>
          <div className="pl-4 flex flex-col gap-1">
            <NavItem
              href="/dashboard/analytics/merchants"
              icon={<StoreIcon className="size-4 mr-2" />}
            >
              Merchants
            </NavItem>
            <NavItem
              href="/dashboard/analytics/categories"
              icon={<TagsIcon className="size-4 mr-2" />}
            >
              Categories
            </NavItem>
            <NavItem href="/dashboard/analytics/trips" icon={<PlaneIcon className="size-4 mr-2" />}>
              Trips
            </NavItem>
          </div>
          <NavItem href="/dashboard/assistant" icon={<SparklesIcon className="size-4 mr-2" />}>
            Assistant
          </NavItem>
          <NavItem href="/dashboard/integrations" icon={<PlugIcon className="size-4 mr-2" />}>
            Integrations
          </NavItem>
        </nav>
        <Separator />
        <div className="flex flex-col gap-2 p-4">
          <Suspense
            fallback={
              <>
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-9 w-full" />
              </>
            }
          >
            <NavbarMainCurrency />
          </Suspense>
        </div>
      </aside>
    </NavbarShell>
  );
}
