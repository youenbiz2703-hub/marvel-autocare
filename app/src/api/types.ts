export type Role = 'owner' | 'manager' | 'counter'
export type BodyType = 'sedan' | 'suv' | 'mpv' | 'hatchback' | 'other'
export type CarRule = 'any_registered_car' | 'one_named_car'
export type PaymentMethod = 'cash' | 'card' | 'duitnow' | 'ewallet' | 'other' | 'online'

export interface Me { id: string; full_name: string; role: Role; branch_id: string | null; branch_name: string }
export interface DemoUser { id: string; label: string }

export interface CustomerHit { customer_id: string; full_name: string; phone: string; plates: string[]; active_packages: number }
export interface Vehicle { id: string; plate: string; brand_model: string | null; body_type: BodyType; active: boolean }
export interface CustomerPackage {
  id: string; name: string; car_rule: CarRule; vehicle_id: string | null
  uses_total: number; uses_remaining: number; expires_at: string | null
}
export interface HistoryRow { at: string; what: string; plate: string | null; staff: string | null; detail: string | null }
export interface CustomerDetail {
  id: string; full_name: string; phone: string; created_at: string; page_token: string
  consent_source: 'counter' | 'legacy_import'; marketing_opt_in: boolean
  vehicles: Vehicle[]; packages: CustomerPackage[]; history: HistoryRow[]
}

export interface PackageType { id: string; name: string; uses_total: number; price_sen: number; validity_days: number | null; car_rule: CarRule; active: boolean }
export interface Service { id: string; name: string; price_sen: number; active: boolean }
export interface SizePrice { id: string; package_type_id: string | null; service_id: string | null; body_type: BodyType; price_sen: number }
export interface PriceList { packages: PackageType[]; services: Service[]; size_prices: SizePrice[] }
export type JobStatus = 'waiting' | 'washing' | 'ready' | 'collected' | 'cancelled'
export interface Job {
  id: string; plate: string; services: string; status: JobStatus; bay: string | null; washer: string | null; notes: string | null
  created_at: string; started_at: string | null; ready_at: string | null; collected_at: string | null
  customer: string | null; phone: string | null; page_token: string | null
}
export interface QueueStats { checked_in: number; waiting: number; washing: number; ready: number; collected: number; avg_wash_minutes: number | null; avg_wait_minutes: number | null }
export interface DayClosing { expected_cash_sen: number; closing: { counted_cash_sen: number; variance_sen: number; note: string | null; closed_by: string | null; closed_at: string } | null }

export interface SaleItemInput { type: 'package' | 'service'; id: string; qty: number }
export interface SaleInput {
  customer_id: string | null; vehicle_id: string | null; items: SaleItemInput[]
  payment_method: PaymentMethod; discount_sen: number; reason: string | null
}
export interface SaleDetail {
  id: string; status: 'pending_approval' | 'awaiting_payment' | 'completed' | 'voided'; subtotal_sen: number; discount_sen: number; total_sen: number
  payment_method: PaymentMethod; customer_name: string | null; customer_phone: string | null
  plate: string | null; staff: string | null; completed_at: string | null
  items: { description: string; quantity: number; list_price_sen: number }[]
  request: { id: string; status: string; decision_note: string | null } | null
  payment: { id: string; status: 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled'; checkout_url: string | null; provider: string } | null
}
export interface Approver { id: string; full_name: string; role: Role }
export interface Approval {
  id: string; kind: 'discount' | 'car_change' | 'add_car'; status: string; amount_sen: number | null; reason: string
  requested_at: string; requested_by: string | null; decided_by: string | null; customer: string | null; plate: string | null; item: string | null
}
export interface DailyReport {
  sales_received_sen: number; payments: number; by_method: Record<string, number>; packages_sold: number
  package_uses: number; discounts_approved: number; discounts_approved_sen: number; discounts_declined: number
}
export interface SaleRow { id: string; at: string; customer: string | null; plate: string | null; items: string; payment_method: string; total_sen: number; discount_sen: number; staff: string | null }
export interface StaffRow { id: string; full_name: string; role: Role; branch: string | null; branch_id: string | null; max_discount_sen: number | null; active: boolean; has_pin: boolean }
export interface Branch { id: string; name: string }
export interface StaffInput { full_name: string; role: Role; branch_id: string | null; max_discount_sen: number | null }
export interface Promotion { id: string; title: string; details: string | null; starts_on: string; ends_on: string; active: boolean }
export interface Review { id: string; created_at: string; rating: number; comment: string | null; customer: string | null }
export interface ExportFile { name: string; rows: Record<string, unknown>[] }
export interface ShopPackage { id: string; name: string; uses_total: number; validity_days: number | null; car_rule: CarRule; price_sen: number; prices: Record<string, number> | null }
export interface CustomerShop { cars: { id: string; plate: string }[]; packages: ShopPackage[]; marketing_opt_in: boolean }
export interface Purchase { sale_id: string; status: string; total_sen: number; item: string; at: string; checkout_url: string | null }
export interface ChatMsg { id: number; sender: 'customer' | 'staff'; body: string; at: string; staff: string | null; read?: boolean }
export interface ChatThread { customer_id: string; full_name: string; phone: string; last_body: string; last_at: string; last_sender: string; unread: number }
export type Segment = 'all' | 'inactive' | 'expiring' | 'low_balance' | 'no_package'
export interface AudienceRow { customer_id: string; full_name: string; phone: string; page_token: string; detail: string | null }
export interface Campaign { id: string; name: string; segment: Segment; message: string; created_at: string; total: number; sent: number; skipped: number; failed: number; pending: number }
export interface Recipient { customer_id: string; full_name: string; phone: string; page_token: string; status: 'pending' | 'sent' | 'failed' | 'skipped'; error: string | null }
export interface Camera { id: string; name: string; direction: 'entry' | 'exit'; auto_queue: boolean; active: boolean }
export interface Sighting { id: number; camera: string; direction: string; plate: string; confidence: number | null; seen_at: string; customer: string | null; outcome: string | null }
export interface CameraException { plate: string; first_seen: string; last_seen: string; customer: string | null; visits: number; reason: string }
export interface JobPhoto { id: string; stage: 'check_in' | 'collection'; url: string; note: string | null; taken_at: string }

export interface CustomerPageData {
  first_name: string
  packages: { name: string; uses_remaining: number; uses_total: number; expires_at: string | null; car_rule: CarRule; named_car: string | null }[]
  cars: string[]
  promotions: { title: string; details: string | null; ends_on: string }[]
}

export interface LegacyRow {
  customer_ref?: string; name?: string; phone?: string; plate?: string; car_model?: string; body_type?: string
  package_name?: string; total_uses?: string; uses_left?: string; expiry_date?: string; car_rule?: string; package_ref?: string
}
export interface ImportRowResult { row: number; status: 'imported' | 'skipped' | 'error'; name: string | null; phone: string | null; plate: string | null; package: string | null; notes: string[] }
export interface ImportResult {
  committed: boolean
  summary: { rows: number; customers_new: number; customers_existing: number; cars_new: number; packages_new: number; washes_carried_over: number; skipped: number; errors: number; with_notes: number }
  rows: ImportRowResult[]
}

export interface Api {
  mode: 'demo' | 'live'
  ready(): Promise<void>
  me(): Promise<Me | null>
  demoUsers?: DemoUser[]
  switchUser?(id: string): Promise<void>
  signIn?(email: string, password: string): Promise<void>
  signOut?(): Promise<void>
  searchCustomers(q: string): Promise<CustomerHit[]>
  customer(id: string): Promise<CustomerDetail>
  registerCustomer(i: { full_name: string; phone: string; plate: string; brand_model: string; body_type: BodyType; consent: boolean }): Promise<string>
  addVehicle(customerId: string, plate: string, brandModel: string, bodyType: BodyType, reason: string | null): Promise<string>
  usePackage(pkgId: string, vehicleId: string): Promise<number>
  requestCarChange(pkgId: string, vehicleId: string, reason: string): Promise<string>
  priceList(): Promise<PriceList>
  createSale(i: SaleInput): Promise<string>
  sale(id: string): Promise<SaleDetail>
  sellAtListPrice(saleId: string): Promise<void>
  approvers(): Promise<Approver[]>
  approveWithPin(reqId: string, managerId: string, pin: string, approve: boolean): Promise<string>
  approvals(onlyPending: boolean): Promise<Approval[]>
  decideApproval(reqId: string, approve: boolean, note: string | null): Promise<void>
  reportDaily(day: string): Promise<DailyReport>
  salesOn(day: string): Promise<SaleRow[]>
  packageTypes(): Promise<PackageType[]>
  updatePackageType(id: string, patch: Partial<Pick<PackageType, 'price_sen' | 'active' | 'name'>>): Promise<void>
  services(): Promise<Service[]>
  updateService(id: string, patch: Partial<Pick<Service, 'price_sen' | 'active'>>): Promise<void>
  staffList(): Promise<StaffRow[]>
  customerPage(token: string): Promise<CustomerPageData | null>
  submitReview(token: string, rating: number, comment: string): Promise<boolean>
  importLegacy(rows: LegacyRow[], commit: boolean): Promise<ImportResult>
  confirmConsent(customerId: string): Promise<void>
  reissuePageToken(customerId: string): Promise<string>
  // online payment
  startOnlinePayment(saleId: string): Promise<{ url: string; payment_id: string }>
  payAtCounterInstead(saleId: string, method: PaymentMethod): Promise<void>
  simulatePayment?(saleId: string): Promise<string>
  // owner setup
  createPackageType(p: Omit<PackageType, 'id' | 'active'>): Promise<void>
  createService(s: { name: string; price_sen: number }): Promise<void>
  promotions(): Promise<Promotion[]>
  createPromotion(p: Omit<Promotion, 'id' | 'active'>): Promise<void>
  updatePromotion(id: string, patch: Partial<Omit<Promotion, 'id'>>): Promise<void>
  reviews(): Promise<Review[]>
  exportData(): Promise<ExportFile[]>
  // staff
  branches(): Promise<Branch[]>
  inviteStaff(i: StaffInput & { email: string }): Promise<void>
  updateStaff(id: string, i: StaffInput & { active: boolean }): Promise<string | null>
  resetStaffPin(id: string): Promise<void>
  setMyPin(pin: string): Promise<void>
  // operations
  setSizePrice(kind: 'package' | 'service', id: string, body: BodyType, price_sen: number | null): Promise<void>
  jobs(): Promise<Job[]>
  queueStats(): Promise<QueueStats>
  checkIn(i: { plate: string; services: string; bay?: string; notes?: string; sale_id?: string }): Promise<string>
  setJobStatus(id: string, status: JobStatus, washer?: string): Promise<void>
  dayClosing(day: string): Promise<DayClosing>
  closeDay(day: string, counted_sen: number, note: string): Promise<void>
  // Phase 2: customer page
  customerShop(token: string): Promise<CustomerShop | null>
  customerBuyPackage(token: string, packageTypeId: string, vehicleId: string | null): Promise<{ url: string; sale_id: string }>
  simulateCustomerPayment?(saleId: string): Promise<string>
  customerPurchases(token: string): Promise<Purchase[]>
  setMarketingPreference(token: string, optIn: boolean): Promise<void>
  customerChat(token: string): Promise<ChatMsg[]>
  customerSendMessage(token: string, body: string): Promise<void>
  // Phase 2: staff
  setCustomerMarketing(customerId: string, optIn: boolean): Promise<void>
  chatThreads(): Promise<ChatThread[]>
  chatThread(customerId: string): Promise<ChatMsg[]>
  staffReply(customerId: string, body: string): Promise<void>
  marketingAudience(segment: Segment, days: number | null): Promise<AudienceRow[]>
  createCampaign(name: string, segment: Segment, days: number | null, message: string): Promise<string>
  campaigns(): Promise<Campaign[]>
  campaignRecipients(campaignId: string): Promise<Recipient[]>
  markRecipient(campaignId: string, customerId: string, status: 'sent' | 'skipped' | 'pending'): Promise<void>
  sendCampaignApi(campaignId: string): Promise<{ sent: number; failed: number; more: boolean }>
  cameras(): Promise<Camera[]>
  addCamera(c: { name: string; direction: 'entry' | 'exit'; auto_queue: boolean }): Promise<void>
  updateCamera(id: string, patch: Partial<Omit<Camera, 'id'>>): Promise<void>
  sightings(day: string): Promise<Sighting[]>
  cameraExceptions(day: string): Promise<CameraException[]>
  simulateSighting?(cameraId: string, plate: string): Promise<string>
  cameraWebhookUrl?(cameraId: string): string
  jobPhotos(jobId: string): Promise<JobPhoto[]>
  addJobPhoto(jobId: string, stage: 'check_in' | 'collection', file: File, note: string): Promise<void>
  // live sign-in extras
  requestPasswordReset?(email: string): Promise<void>
  setPassword?(password: string): Promise<void>
  passwordSetupNeeded?: boolean
}
