import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider, Navigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider, MutationCache } from '@tanstack/react-query'
import { ConfigProvider, App as AntdApp } from 'antd'
import arEG from 'antd/locale/ar_EG'
import { toast } from './shared/toast'
import './i18n'
import './index.css'
import './theme.css'
import App, { ErrorBoundary } from './App.tsx'
import MainLayout from './layouts/MainLayout'
import BranchLayout from './layouts/BranchLayout'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import UsersList from './pages/users/UsersList'
import ClientsList from './pages/users/ClientsList'
import UserDetail from './pages/users/UserDetail'
import CreateStaff from './pages/users/CreateStaff'
import CreateBranchManager from './pages/users/CreateBranchManager'
import ManagerPermissions from './pages/users/ManagerPermissions'
import CreateUser from './pages/users/CreateUser'
import BookingsList from './pages/bookings/BookingsList'
import BookingDetail from './pages/bookings/BookingDetail'
import CreateFreeTicket from './pages/bookings/CreateFreeTicket'
import TripsList from './pages/trips/TripsList'
import TripDetail from './pages/trips/TripDetail'
import EventsList from './pages/events/EventsList'
import EventDetail from './pages/events/EventDetail'
import Notifications from './pages/notifications/Notifications'
import Banners from './pages/cms/Banners'
import Offers from './pages/cms/Offers'
import OfferProducts from './pages/cms/OfferProducts'
import SubscriptionPlans from './pages/cms/SubscriptionPlans'
import Coupons from './pages/cms/Coupons'
import Packages from './pages/cms/Packages'
import Activities from './pages/cms/Activities'
import OrganizingBranches from './pages/cms/OrganizingBranches'
import IntroVideo from './pages/cms/IntroVideo'
import PaymentsList from './pages/finance/PaymentsList'
import PaymentDetail from './pages/finance/PaymentDetail'
import EInvoicesList from './pages/finance/EInvoicesList'
import EInvoiceDetail from './pages/finance/EInvoiceDetail'
import GiftRefundRequests from './pages/finance/GiftRefundRequests'
import SubscriptionsList from './pages/transactions/SubscriptionsList'
import OfferBookingsList from './pages/transactions/OfferBookingsList'
import SubscriptionDetail from './pages/transactions/SubscriptionDetail'
import OfferBookingDetail from './pages/transactions/OfferBookingDetail'
import Loyalty from './pages/marketing/Loyalty'
import WhatsAppCampaigns from './pages/marketing/WhatsAppCampaigns'
import TicketBatches from './pages/marketing/TicketBatches'
import Rewards from './pages/marketing/Rewards'
import Referrals from './pages/marketing/Referrals'
import WalletsList from './pages/finance/WalletsList'
import Branches from './pages/content/Branches'
import Addons from './pages/content/Addons'
import SchoolAddons from './pages/content/SchoolAddons'
import PrivateEventAddons from './pages/content/PrivateEventAddons'
import Reviews from './pages/feedback/Reviews'
import Tickets from './pages/support/Tickets'
import ReportsOverview from './pages/reports/Overview'
import FinancialReport from './pages/reports/Financial'
import OperationsReport from './pages/reports/Operations'
import Settings from './pages/Settings'
import Analytics from './Analytics'
import MetaPixel from './MetaPixel'
import SearchPage from './pages/Search'
import NotFound from './pages/NotFound'
import BranchDashboard from './pages-branch/Dashboard'
import BranchInfo from './pages-branch/branch/BranchInfo'
import BranchBookings from './pages-branch/bookings/BookingsList'
import BranchBookingDetailPage from './pages-branch/bookings/BookingDetailPage'
import BranchEvents from './pages-branch/events/EventsList'
import BranchTrips from './pages-branch/trips/TripsList'
import BranchOfferBookings from './pages-branch/offer-bookings/OfferBookingsList'
import BranchOfferBookingDetail from './pages-branch/offer-bookings/OfferBookingDetail'
import BranchStaff from './pages-branch/staff/StaffList'
import BranchReports from './pages-branch/reports/Overview'
import BranchSubscriptions from './pages-branch/subscriptions/SubscriptionsList'
import BranchSubscriptionDetail from './pages-branch/subscriptions/SubscriptionDetail'
import { useAuth, canManageWallets } from './shared/auth'

function RequireRoles(props: { roles: string[]; element: any }) {
  const { roles, element } = props
  const Guarded = () => {
    const { me, status } = useAuth()
    if (status === 'loading') return null
    const allowed = me?.roles?.some(r => roles.includes(r))
    return allowed ? element : <Navigate to="/login" replace />
  }
  return <Guarded />
}

function RequireWalletAccess(props: { element: any; fallback?: string }) {
  const { element, fallback = '/branch' } = props
  const Guarded = () => {
    const { me, status } = useAuth()
    if (status === 'loading') return null
    return canManageWallets(me as any) ? element : <Navigate to={fallback} replace />
  }
  return <Guarded />
}

const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  {
    path: '/',
    element: <App />, // neutral guard layer
    children: [
      { index: true, element: <RootRedirect /> },
      {
        path: '/admin',
        element: <RequireRoles roles={['admin']} element={<MainLayout />} />,
        children: [
          { index: true, element: <Dashboard /> },
          { path: 'dashboard', element: <Dashboard /> },
      
          // Users Management
          { path: 'users', element: <UsersList /> },
          { path: 'users/:id', element: <UserDetail /> },
          { path: 'clients', element: <ClientsList /> },
          { path: 'clients/new', element: <CreateUser /> },
          { path: 'staff/new', element: <CreateStaff /> },
          { path: 'branch-managers/new', element: <CreateBranchManager /> },
          { path: 'branch-managers/permissions', element: <ManagerPermissions /> },
      
          // Bookings Management
          { path: 'bookings', element: <BookingsList /> },
          { path: 'bookings/free-ticket', element: <CreateFreeTicket /> },
          { path: 'bookings/:id', element: <BookingDetail /> },
      
          // School Trips Management
          { path: 'trips', element: <TripsList /> },
          { path: 'trips/:id', element: <TripDetail /> },
      
          // Special Events Management
          { path: 'events', element: <EventsList /> },
          { path: 'events/:id', element: <EventDetail /> },

          // Notifications
          { path: 'notifications', element: <Notifications /> },

          // CMS
          { path: 'cms/banners', element: <Banners /> },
          { path: 'cms/offers', element: <Offers /> },
          { path: 'cms/offer-products', element: <OfferProducts /> },
          { path: 'cms/subscription-plans', element: <SubscriptionPlans /> },
          { path: 'cms/coupons', element: <Coupons /> },
          { path: 'cms/welcome-offers', element: <Coupons welcome /> },
          { path: 'cms/packages', element: <Packages /> },
          { path: 'cms/activities', element: <Activities /> },
          { path: 'cms/organizing-branches', element: <OrganizingBranches /> },
          { path: 'cms/intro-video', element: <IntroVideo /> },

          // Content
          { path: 'content/branches', element: <Branches /> },
          { path: 'content/addons', element: <Addons /> },
          { path: 'content/school-addons', element: <SchoolAddons /> },
          { path: 'content/private-event-addons', element: <PrivateEventAddons /> },

          // Finance
          { path: 'finance/payments', element: <PaymentsList /> },
          { path: 'finance/payments/:id', element: <PaymentDetail /> },
          { path: 'finance/einvoices', element: <EInvoicesList /> },
          { path: 'finance/einvoices/:id', element: <EInvoiceDetail /> },
          { path: 'finance/wallets', element: <WalletsList /> },
          { path: 'finance/gift-refunds', element: <GiftRefundRequests /> },
          { path: 'finance/subscriptions', element: <SubscriptionsList /> },
          { path: 'finance/subscriptions/:id', element: <SubscriptionDetail /> },
          { path: 'finance/offer-bookings', element: <OfferBookingsList /> },
          { path: 'finance/offer-bookings/:id', element: <OfferBookingDetail /> },

          // Marketing
          { path: 'marketing/loyalty', element: <Loyalty /> },
          { path: 'marketing/whatsapp-campaigns', element: <WhatsAppCampaigns /> },
          { path: 'marketing/ticket-batches', element: <TicketBatches /> },
          { path: 'marketing/rewards', element: <Rewards /> },
          { path: 'marketing/referrals', element: <Referrals /> },

          // Feedback/Support/Reports
          { path: 'feedback/reviews', element: <Reviews /> },
          { path: 'support/tickets', element: <Tickets /> },
          { path: 'reports/overview', element: <ReportsOverview /> },
          { path: 'reports/financial', element: <FinancialReport /> },
          { path: 'reports/operations', element: <OperationsReport /> },
          { path: 'search', element: <SearchPage /> },
          { path: 'settings', element: <Settings /> },
          { path: '*', element: <NotFound /> },
        ],
      },
      {
        path: '/branch',
        element: <RequireRoles roles={['branch_manager']} element={<BranchLayout />} />,
        children: [
          { index: true, element: <BranchDashboard /> },
          { path: 'branch', element: <BranchInfo /> },
          { path: 'offers', element: <Offers /> },
          { path: 'coupons', element: <Coupons /> },
          { path: 'bookings', element: <BranchBookings /> },
          { path: 'bookings/:id', element: <BranchBookingDetailPage /> },
          { path: 'events', element: <BranchEvents /> },
          { path: 'trips', element: <BranchTrips /> },
          { path: 'offer-bookings', element: <BranchOfferBookings /> },
          { path: 'offer-bookings/:id', element: <BranchOfferBookingDetail /> },
          { path: 'subscriptions', element: <BranchSubscriptions /> },
          { path: 'subscriptions/:id', element: <BranchSubscriptionDetail /> },
          { path: 'staff', element: <BranchStaff /> },
          { path: 'wallets', element: <RequireWalletAccess element={<WalletsList />} /> },
          { path: 'reports', element: <BranchReports /> },
          { path: 'reports/financial', element: <FinancialReport branchMode /> },
          { path: 'reports/operations', element: <OperationsReport branchMode /> },
          { path: '*', element: <NotFound /> },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
])

const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      // Allow per-mutation opt-out via meta.silent or meta.silentError
      const meta = (mutation.meta || {}) as { silent?: boolean; silentError?: boolean; errorMessage?: string }
      if (meta.silent || meta.silentError) return
      const msg = meta.errorMessage || (error as any)?.message || 'حدث خطأ — حاول مرة أخرى'
      toast.error(String(msg))
    },
    onSuccess: (_data, _vars, _ctx, mutation) => {
      // Opt-in success toast via meta.successMessage; pages that already call message.success
      // simply don't set meta and avoid duplicate toasts.
      const meta = (mutation.meta || {}) as { silent?: boolean; successMessage?: string }
      if (meta.silent || !meta.successMessage) return
      toast.success(meta.successMessage)
    },
  }),
})

const lang = (typeof localStorage !== 'undefined' && localStorage.getItem('console_lang')) || 'ar'
const direction = lang === 'ar' ? 'rtl' : 'ltr'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider direction={direction} locale={lang === 'ar' ? arEG : undefined}>
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          <ErrorBoundary>
            <Analytics />
            <MetaPixel />
            <RouterProvider router={router} />
          </ErrorBoundary>
        </QueryClientProvider>
      </AntdApp>
    </ConfigProvider>
  </StrictMode>,
)

function RootRedirect() {
  try {
    const mode = localStorage.getItem('ui_mode')
    if (mode === 'branch') return <Navigate to="/branch" replace />
  } catch {}
  return <Navigate to="/admin" replace />
}
