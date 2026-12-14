import { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AdminLayout, FullScreen } from "./Layout";
import { useSession } from "./session";
import { startPath } from "@payrio/core";
import { t } from "./i18n";
import { Login } from "./pages/Login";
import { DeviceSetup } from "./pages/DeviceSetup";
import { KitchenDisplay } from "./pages/Kitchen";
import { Reservations } from "./pages/Reservations";
import { FloorPlan } from "./pages/pos/FloorPlan";
import { OrderScreen } from "./pages/pos/OrderScreen";
import { OrderDetail, OrdersList } from "./pages/pos/Orders";
import { PosMore } from "./pages/pos/More";
import { Categories, Modifiers, Products, Promotions } from "./pages/backoffice/Catalog";
import { PurchaseOrders, Serials, Stock, StockCounts, Suppliers, Transfers } from "./pages/backoffice/Inventory";
import { Customers, Employees, GiftCards, Roles, Shifts, Timesheets } from "./pages/backoffice/People";
import { Dashboard, Reports, SavedReports } from "./pages/backoffice/Reports";
import { AuditLog, Fiscal, FloorEditor, Locations, Printers, Registers, Settings } from "./pages/backoffice/Setup";
import { QrOrder } from "./pages/public/QrOrder";
import { OnlineShop } from "./pages/public/OnlineShop";
import { BookTable } from "./pages/public/BookTable";
import { PaidPage, PaySimulator, ReceiptPage, ReviewPage, UnsubscribePage } from "./pages/public/Pay";
import { CustomerDisplay, DeliveryInbox, TaskRuns } from "./pages/pos/Extras";
import { Accounting, DeliveryConnections, Developer, Integrations } from "./pages/backoffice/Integrations";
import { AbandonedCarts, DocumentImports, Layaways, Quotes, ServiceOrders, Shipments, SpecialOrders, Subscriptions, SupplierReturns, Waybills } from "./pages/backoffice/Retail";
import { Campaigns, Outbox, Reviews, Segments, TaskLists } from "./pages/backoffice/Marketing";
import { Assistant } from "./pages/planning/Assistant";
import { Commissions, CustomerGroups, Invoices, Lots, Payroll, Screens } from "./pages/backoffice/Business";
import { MenuBoard, PickupBoard } from "./pages/public/Boards";
import { ForecastPage } from "./pages/planning/Forecast";
import { MarketPage } from "./pages/planning/Market";
import { SocialPage } from "./pages/planning/Social";
import { EventDetail, EventsPage } from "./pages/planning/Events";
import { CountAnalysis, FoodCost, MenuEngineering, PrepList, Reorder, Waste } from "./pages/backoffice/CostControl";
import { Absences, HaccpLog, LiveLabour, StaffPlanner, TeamQuality } from "./pages/backoffice/Team";
import { TeamApp } from "./pages/team/TeamApp";
import { Kiosk } from "./pages/Kiosk";
import { RoleHome } from "./pages/RoleHome";
import { Inbox } from "./pages/channels/Inbox";
import { WebChat } from "./pages/channels/WebChat";
import { SupplierOrder } from "./pages/channels/SupplierOrder";
import { ReceiptFlow, Receiving, SupplierClaims } from "./pages/receiving/Receiving";
import { LossPrevention } from "./pages/control/LossPrevention";
import { CheckPage, MyChecks } from "./pages/control/Checks";
import { CoursePlayer, MyTraining, TutorialCoach, VerifyCertificate } from "./pages/training/Learn";
import { TrainingAdmin } from "./pages/training/TrainingAdmin";

const RECEIVE = ["goods.receive", "purchasing.manage", "inventory.manage"];
const CHECKS = ["goods.receive", "inventory.manage", "purchasing.manage", "loss.view", "employees.manage"];

/**
 * Redirects to the login when nobody is signed in, and hides pages the employee may not open.
 * `perm` is required; with `anyPerm` one of the listed permissions is enough.
 */
function Protected({ perm, anyPerm, children }: { perm?: string; anyPerm?: string[]; children: ReactNode }) {
  const { employee, ready, can, canAny } = useSession();
  if (!ready) return <div className="login-screen" />;
  if (!employee) return <Navigate to="/login" replace />;
  if ((perm && !can(perm)) || (anyPerm && !canAny(anyPerm))) return <div className="main"><h1>{t("No permission")}</h1><p className="muted">{t("Ask a manager to grant you access.")}</p></div>;
  return <>{children}</>;
}

/** The POS start screen depends on the device mode: floor plan for table service, sales screen otherwise. */
function PosHome() {
  const { device } = useSession();
  if (!device.registerId) return <Navigate to="/setup" replace />;
  return device.mode === "hospitality" ? <FloorPlan /> : <OrderScreen />;
}

function Home() {
  const { employee, device, ready, can, workspace } = useSession();
  if (!ready) return null;
  if (!employee) return <Navigate to="/login" replace />;
  return <Navigate to={startPath(workspace, device, can)} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <TutorialCoach />
      <Routes>
        {/* Guest pages (no login) */}
        <Route path="/t/:token" element={<QrOrder />} />
        <Route path="/shop/:locationId" element={<OnlineShop />} />
        <Route path="/book/:locationId" element={<BookTable />} />
        <Route path="/chat/:locationId" element={<WebChat />} />
        <Route path="/po/:token" element={<SupplierOrder />} />
        <Route path="/pay/simulate/:id" element={<PaySimulator />} />
        <Route path="/paid" element={<PaidPage />} />
        <Route path="/shop" element={<PaidPage />} />
        <Route path="/receipt/:id" element={<ReceiptPage />} />
        <Route path="/board/:locationId" element={<PickupBoard />} />
        <Route path="/menu-board/:locationId" element={<MenuBoard />} />
        <Route path="/review/:token" element={<ReviewPage />} />
        <Route path="/unsubscribe/:id" element={<UnsubscribePage />} />
        <Route path="/verify/:code" element={<VerifyCertificate />} />
        <Route path="/display/:registerId" element={<Protected><CustomerDisplay /></Protected>} />

        <Route path="/team" element={<TeamApp />} />
        <Route path="/prep" element={<Protected><PrepList standalone /></Protected>} />
        <Route path="/kiosk" element={<Protected perm="pos.sell"><Kiosk /></Protected>} />
        <Route path="/login" element={<Login />} />
        <Route path="/setup" element={<Protected><DeviceSetup /></Protected>} />
        <Route path="/" element={<Home />} />

        <Route element={<FullScreen />}>
          <Route path="/pos" element={<Protected perm="pos.sell"><PosHome /></Protected>} />
          <Route path="/pos/new" element={<Protected perm="pos.sell"><OrderScreen key="new" /></Protected>} />
          <Route path="/pos/quick" element={<Protected perm="pos.sell"><OrderScreen key="quick" /></Protected>} />
          <Route path="/pos/order/:id" element={<Protected perm="pos.sell"><OrderScreen /></Protected>} />
          <Route path="/pos/orders" element={<Protected perm="pos.sell"><OrdersList /></Protected>} />
          <Route path="/pos/orders/:id" element={<Protected perm="pos.sell"><OrderDetail /></Protected>} />
          <Route path="/pos/more" element={<Protected perm="pos.sell"><PosMore /></Protected>} />
          <Route path="/pos/delivery" element={<Protected perm="pos.sell"><DeliveryInbox /></Protected>} />
          <Route path="/pos/tasks" element={<Protected><TaskRuns /></Protected>} />
          <Route path="/kds" element={<Protected perm="kitchen.view"><KitchenDisplay /></Protected>} />
          <Route path="/reservations" element={<Protected perm="reservations.manage"><Reservations /></Protected>} />
        </Route>

        <Route element={<Protected><AdminLayout /></Protected>}>
          <Route path="/home" element={<RoleHome />} />
          <Route path="/learn" element={<MyTraining />} />
          <Route path="/learn/:id" element={<CoursePlayer />} />
        </Route>

        <Route path="/admin" element={<Protected><AdminLayout /></Protected>}>
          <Route index element={<Protected perm="reports.view"><Dashboard /></Protected>} />
          <Route path="reports" element={<Protected perm="reports.view"><Reports /></Protected>} />
          <Route path="inbox" element={<Protected anyPerm={["reservations.manage", "purchasing.manage", "employees.manage"]}><Inbox /></Protected>} />
          <Route path="assistant" element={<Protected perm="reports.view"><Assistant /></Protected>} />
          <Route path="forecast" element={<Protected perm="reports.view"><ForecastPage /></Protected>} />
          <Route path="market" element={<Protected perm="reports.view"><MarketPage /></Protected>} />
          <Route path="social" element={<Protected perm="reports.view"><SocialPage /></Protected>} />
          <Route path="events" element={<Protected perm="reports.view"><EventsPage /></Protected>} />
          <Route path="events/:id" element={<Protected perm="reports.view"><EventDetail /></Protected>} />
          <Route path="invoices" element={<Protected anyPerm={["customers.manage", "accounting.export"]}><Invoices /></Protected>} />
          <Route path="lots" element={<Protected perm="inventory.manage"><Lots /></Protected>} />
          <Route path="payroll" element={<Protected anyPerm={["timeclock.manage", "accounting.export"]}><Payroll /></Protected>} />
          <Route path="commissions" element={<Protected perm="reports.view"><Commissions /></Protected>} />
          <Route path="customer-groups" element={<Protected perm="customers.manage"><CustomerGroups /></Protected>} />
          <Route path="screens" element={<Protected perm="locations.manage"><Screens /></Protected>} />
          <Route path="saved-reports" element={<Protected perm="reports.view"><SavedReports /></Protected>} />
          <Route path="accounting" element={<Protected anyPerm={["reports.view", "accounting.export"]}><Accounting /></Protected>} />
          <Route path="quotes" element={<Protected perm="pos.sell"><Quotes /></Protected>} />
          <Route path="service-orders" element={<Protected perm="pos.sell"><ServiceOrders /></Protected>} />
          <Route path="special-orders" element={<Protected perm="pos.sell"><SpecialOrders /></Protected>} />
          <Route path="layaways" element={<Protected perm="pos.sell"><Layaways /></Protected>} />
          <Route path="supplier-returns" element={<Protected perm="purchasing.manage"><SupplierReturns /></Protected>} />
          <Route path="document-imports" element={<Protected perm="purchasing.manage"><DocumentImports /></Protected>} />
          <Route path="waybills" element={<Protected perm="inventory.manage"><Waybills /></Protected>} />
          <Route path="shipments" element={<Protected perm="inventory.manage"><Shipments /></Protected>} />
          <Route path="subscriptions" element={<Protected perm="customers.manage"><Subscriptions /></Protected>} />
          <Route path="abandoned-carts" element={<Protected perm="customers.manage"><AbandonedCarts /></Protected>} />
          <Route path="segments" element={<Protected perm="marketing.manage"><Segments /></Protected>} />
          <Route path="campaigns" element={<Protected perm="marketing.manage"><Campaigns /></Protected>} />
          <Route path="reviews" element={<Protected perm="marketing.manage"><Reviews /></Protected>} />
          <Route path="outbox" element={<Protected perm="marketing.manage"><Outbox /></Protected>} />
          <Route path="training" element={<Protected anyPerm={["training.manage", "employees.manage"]}><TrainingAdmin /></Protected>} />
          <Route path="task-lists" element={<Protected perm="employees.manage"><TaskLists /></Protected>} />
          <Route path="food-cost" element={<Protected perm="reports.view"><FoodCost /></Protected>} />
          <Route path="menu-engineering" element={<Protected perm="reports.view"><MenuEngineering /></Protected>} />
          <Route path="reorder" element={<Protected perm="purchasing.manage"><Reorder /></Protected>} />
          <Route path="waste" element={<Protected perm="inventory.manage"><Waste /></Protected>} />
          <Route path="count-analysis" element={<Protected perm="inventory.manage"><CountAnalysis /></Protected>} />
          <Route path="prep-list" element={<Protected perm="reports.view"><PrepList /></Protected>} />
          <Route path="planner" element={<Protected perm="timeclock.manage"><StaffPlanner /></Protected>} />
          <Route path="live-labour" element={<Protected perm="reports.view"><LiveLabour /></Protected>} />
          <Route path="absences" element={<Protected perm="timeclock.manage"><Absences /></Protected>} />
          <Route path="haccp" element={<Protected perm="reports.view"><HaccpLog /></Protected>} />
          <Route path="team-quality" element={<Protected perm="reports.view"><TeamQuality /></Protected>} />
          <Route path="integrations" element={<Protected perm="integrations.manage"><Integrations /></Protected>} />
          <Route path="delivery" element={<Protected perm="integrations.manage"><DeliveryConnections /></Protected>} />
          <Route path="developer" element={<Protected perm="integrations.manage"><Developer /></Protected>} />
          <Route path="products" element={<Protected perm="catalog.manage"><Products /></Protected>} />
          <Route path="categories" element={<Protected perm="catalog.manage"><Categories /></Protected>} />
          <Route path="modifiers" element={<Protected perm="catalog.manage"><Modifiers /></Protected>} />
          <Route path="promotions" element={<Protected perm="catalog.manage"><Promotions /></Protected>} />
          <Route path="stock" element={<Protected perm="inventory.manage"><Stock /></Protected>} />
          <Route path="purchase-orders" element={<Protected perm="purchasing.manage"><PurchaseOrders /></Protected>} />
          <Route path="transfers" element={<Protected perm="inventory.manage"><Transfers /></Protected>} />
          <Route path="stock-counts" element={<Protected perm="inventory.manage"><StockCounts /></Protected>} />
          <Route path="suppliers" element={<Protected perm="purchasing.manage"><Suppliers /></Protected>} />
          <Route path="serials" element={<Protected perm="inventory.manage"><Serials /></Protected>} />
          <Route path="customers" element={<Protected perm="customers.manage"><Customers /></Protected>} />
          <Route path="gift-cards" element={<Protected perm="giftcards.manage"><GiftCards /></Protected>} />
          <Route path="employees" element={<Protected perm="employees.manage"><Employees /></Protected>} />
          <Route path="roles" element={<Protected perm="employees.manage"><Roles /></Protected>} />
          <Route path="timesheets" element={<Protected perm="timeclock.manage"><Timesheets /></Protected>} />
          <Route path="shifts" element={<Protected perm="timeclock.manage"><Shifts /></Protected>} />
          <Route path="locations" element={<Protected perm="locations.manage"><Locations /></Protected>} />
          <Route path="registers" element={<Protected perm="locations.manage"><Registers /></Protected>} />
          <Route path="printers" element={<Protected perm="locations.manage"><Printers /></Protected>} />
          <Route path="floors" element={<Protected perm="locations.manage"><FloorEditor /></Protected>} />
          <Route path="fiscal" element={<Protected perm="fiscal.manage"><Fiscal /></Protected>} />
          <Route path="settings" element={<Protected perm="settings.manage"><Settings /></Protected>} />
          <Route path="audit" element={<Protected perm="settings.manage"><AuditLog /></Protected>} />
          <Route path="receiving" element={<Protected anyPerm={RECEIVE}><Receiving /></Protected>} />
          <Route path="receiving/:id" element={<Protected anyPerm={RECEIVE}><ReceiptFlow /></Protected>} />
          <Route path="supplier-claims" element={<Protected anyPerm={["purchasing.manage", "goods.receive"]}><SupplierClaims /></Protected>} />
          <Route path="loss-prevention" element={<Protected anyPerm={["loss.view", "employees.manage"]}><LossPrevention /></Protected>} />
          <Route path="checks" element={<Protected anyPerm={CHECKS}><MyChecks /></Protected>} />
          <Route path="checks/:id" element={<Protected anyPerm={CHECKS}><CheckPage /></Protected>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
