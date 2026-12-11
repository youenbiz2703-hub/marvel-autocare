// Live mode: the same app talking to Marvel's Supabase project.
// Every write goes through the database functions; reads are filtered by
// row-level security. Not yet run against a real project: test once the
// Supabase project exists.
import { createClient } from '@supabase/supabase-js'
import type { Api, Approval, CustomerDetail, HistoryRow, Me, SaleRow } from './types'

export function createSupabaseApi(url: string, anonKey: string, options?: Parameters<typeof createClient>[2]): Api {
  const sb = createClient(url, anonKey, options)
  // Server functions (payment link, staff invites). Their error text is shown to staff.
  async function invoke<T = any>(name: string, body: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.functions.invoke(name, { body })
    if (error) {
      let msg = error.message
      try { const j = await (error as any).context?.json?.(); if (j?.error) msg = j.error } catch { /* keep the generic message */ }
      throw new Error(msg)
    }
    return data as T
  }
  let branchCache: string | null = null

  const must = <T>(r: { data: T | null; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message)
    return r.data as T
  }
  const rpc = async <T = any>(fn: string, args: Record<string, unknown> = {}) => must<T>(await sb.rpc(fn, args))

  async function branchId(): Promise<string> {
    if (branchCache) return branchCache
    const me = await api.me()
    if (me?.branch_id) return (branchCache = me.branch_id)
    const hq = must<{ id: string }[]>(await sb.from('branches').select('id').eq('is_hq', true).limit(1))
    return (branchCache = hq[0].id)
  }
  const dayRange = (day: string) => {
    const from = new Date(`${day}T00:00:00+08:00`)
    return [from.toISOString(), new Date(from.getTime() + 86400000).toISOString()]
  }

  const api: Api = {
    mode: 'live',
    async ready() {},
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password })
      if (error) throw new Error(error.message)
      branchCache = null
    },
    async signOut() { await sb.auth.signOut(); branchCache = null },
    async me() {
      const { data: u } = await sb.auth.getUser()
      if (!u.user) return null
      const rows = must<any[]>(await sb.from('staff').select('id, full_name, role, branch_id, branches(name)').eq('id', u.user.id))
      const s = rows[0]
      return s ? ({ id: s.id, full_name: s.full_name, role: s.role, branch_id: s.branch_id, branch_name: s.branches?.name ?? 'All branches' } as Me) : null
    },
    searchCustomers: (term) => rpc('search_customers', { p_query: term }),
    async customer(id) {
      const c = must<any>(await sb.from('customers').select('id, full_name, phone, created_at, page_token, consent_source, marketing_opt_in').eq('id', id).single())
      const vehicles = must<any[]>(await sb.from('vehicles').select('id, plate, brand_model, body_type, active').eq('customer_id', id).order('created_at'))
      const packages = must<any[]>(await sb.from('customer_packages')
        .select('id, name, car_rule, vehicle_id, uses_total, uses_remaining, expires_at').eq('customer_id', id).order('created_at', { ascending: false }))
      const pkgIds = packages.map((p) => p.id)
      const uses = pkgIds.length ? must<any[]>(await sb.from('package_usages')
        .select('used_at, balance_after, customer_package_id, vehicles(plate), staff(full_name)').in('customer_package_id', pkgIds)
        .order('used_at', { ascending: false }).limit(15)) : []
      const sales = must<any[]>(await sb.from('sales')
        .select('completed_at, total_sen, payment_method, vehicles(plate), staff(full_name), sale_items(description)')
        .eq('customer_id', id).eq('status', 'completed').order('completed_at', { ascending: false }).limit(15))
      const name = (pid: string) => packages.find((p) => p.id === pid)?.name ?? 'package'
      const history: HistoryRow[] = [
        ...uses.map((u) => ({ at: u.used_at, what: 'Used: ' + name(u.customer_package_id), plate: u.vehicles?.plate ?? null, staff: u.staff?.full_name ?? null, detail: `${u.balance_after} left` })),
        ...sales.map((s) => ({ at: s.completed_at, what: 'Bought: ' + s.sale_items.map((i: any) => i.description).join(', '), plate: s.vehicles?.plate ?? null, staff: s.staff?.full_name ?? null, detail: `RM ${(s.total_sen / 100).toFixed(2)} · ${s.payment_method}` })),
      ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15)
      packages.sort((a, b) => Number(b.uses_remaining > 0) - Number(a.uses_remaining > 0))
      return { ...c, vehicles, packages, history } as CustomerDetail
    },
    async registerCustomer(i) {
      return rpc('register_customer', { p_branch_id: await branchId(), p_full_name: i.full_name, p_phone: i.phone, p_plate: i.plate,
        p_brand_model: i.brand_model, p_body_type: i.body_type, p_consent: i.consent })
    },
    async addVehicle(customerId, plate, brandModel, bodyType, reason) {
      return rpc('add_vehicle', { p_branch_id: await branchId(), p_customer_id: customerId, p_plate: plate, p_brand_model: brandModel, p_body_type: bodyType, p_reason: reason })
    },
    async usePackage(pkgId, vehicleId) {
      return rpc('use_package', { p_branch_id: await branchId(), p_customer_package_id: pkgId, p_vehicle_id: vehicleId })
    },
    async requestCarChange(pkgId, vehicleId, reason) {
      return rpc('request_car_change', { p_branch_id: await branchId(), p_customer_package_id: pkgId, p_new_vehicle_id: vehicleId, p_reason: reason })
    },
    async priceList() {
      return {
        packages: must(await sb.from('package_types').select('*').eq('active', true).order('price_sen', { ascending: false })),
        services: must(await sb.from('services').select('*').eq('active', true).order('name')),
        size_prices: must(await sb.from('size_prices').select('id, package_type_id, service_id, body_type, price_sen')),
      }
    },
    async createSale(i) {
      return rpc('create_sale', { p_branch_id: await branchId(), p_customer_id: i.customer_id, p_vehicle_id: i.vehicle_id, p_items: i.items,
        p_payment_method: i.payment_method, p_discount_sen: i.discount_sen, p_reason: i.reason })
    },
    async sale(id) {
      const s = must<any>(await sb.from('sales').select('id, status, subtotal_sen, discount_sen, total_sen, payment_method, completed_at, customers(full_name, phone), vehicles(plate), staff(full_name), sale_items(description, quantity, list_price_sen)').eq('id', id).single())
      const r = must<any[]>(await sb.from('approval_requests').select('id, status, decision_note').eq('sale_id', id).order('requested_at', { ascending: false }).limit(1))
      const p = must<any[]>(await sb.from('payments').select('id, status, checkout_url, provider').eq('sale_id', id).order('created_at', { ascending: false }).limit(1))
      const { customers, vehicles, staff, sale_items, ...rest } = s
      return { ...rest, customer_name: customers?.full_name ?? null, customer_phone: customers?.phone ?? null, plate: vehicles?.plate ?? null,
        staff: staff?.full_name ?? null, items: sale_items ?? [], request: r[0] ?? null, payment: p[0] ?? null }
    },
    async sellAtListPrice(saleId) { await rpc('sell_at_list_price', { p_sale_id: saleId }) },
    async approvers() { return must(await sb.from('staff').select('id, full_name, role').in('role', ['owner', 'manager']).eq('active', true)) },
    approveWithPin: (reqId, managerId, pin, approve) => rpc('approve_with_pin', { p_request_id: reqId, p_manager_id: managerId, p_pin: pin, p_approve: approve }),
    async approvals(onlyPending) {
      let query = sb.from('approval_requests')
        .select('id, kind, status, amount_sen, reason, requested_at, requester:staff!approval_requests_requested_by_fkey(full_name), decider:staff!approval_requests_decided_by_fkey(full_name), sales(customers(full_name), vehicles(plate), sale_items(description)), customer_packages(name, customers(full_name)), vehicles(plate, customers(full_name))')
        .order('requested_at', { ascending: false }).limit(50)
      if (onlyPending) query = query.eq('status', 'pending')
      const rows = must<any[]>(await query)
      return rows.map((r): Approval => ({
        id: r.id, kind: r.kind, status: r.status, amount_sen: r.amount_sen, reason: r.reason, requested_at: r.requested_at,
        requested_by: r.requester?.full_name ?? null, decided_by: r.decider?.full_name ?? null,
        customer: r.sales?.customers?.full_name ?? r.customer_packages?.customers?.full_name ?? r.vehicles?.customers?.full_name ?? null,
        plate: r.vehicles?.plate ?? r.sales?.vehicles?.plate ?? null,
        item: r.kind === 'discount' ? (r.sales?.sale_items ?? []).map((i: any) => i.description).join(', ') : r.kind === 'car_change' ? r.customer_packages?.name ?? null : 'Add car to customer',
      }))
    },
    async decideApproval(reqId, approve, note) { await rpc('decide_approval', { p_request_id: reqId, p_approve: approve, p_note: note }) },
    reportDaily: (day) => rpc('report_daily', { p_day: day }),
    async salesOn(day) {
      const [from, to] = dayRange(day)
      const rows = must<any[]>(await sb.from('sales')
        .select('id, completed_at, payment_method, total_sen, discount_sen, customers(full_name), vehicles(plate), staff(full_name), sale_items(description, quantity)')
        .eq('status', 'completed').gte('completed_at', from).lt('completed_at', to).order('completed_at', { ascending: false }))
      return rows.map((s): SaleRow => ({
        id: s.id, at: s.completed_at, customer: s.customers?.full_name ?? null, plate: s.vehicles?.plate ?? null,
        items: s.sale_items.map((i: any) => i.description + (i.quantity > 1 ? ` ×${i.quantity}` : '')).join(', '),
        payment_method: s.payment_method, total_sen: s.total_sen, discount_sen: s.discount_sen, staff: s.staff?.full_name ?? null,
      }))
    },
    async packageTypes() { return must(await sb.from('package_types').select('*').order('active', { ascending: false }).order('price_sen', { ascending: false })) },
    async updatePackageType(id, patch) { must(await sb.from('package_types').update(patch).eq('id', id)) },
    async services() { return must(await sb.from('services').select('*').order('active', { ascending: false }).order('name')) },
    async updateService(id, patch) { must(await sb.from('services').update(patch).eq('id', id)) },
    async staffList() {
      const rows = must<any[]>(await sb.from('staff').select('id, full_name, role, branch_id, max_discount_sen, active, branches(name)').order('active', { ascending: false }).order('full_name'))
      const pins = must<any[]>(await sb.rpc('staff_pin_status'))
      return rows.map((s) => ({ id: s.id, full_name: s.full_name, role: s.role, branch: s.branches?.name ?? null, branch_id: s.branch_id,
        max_discount_sen: s.max_discount_sen, active: s.active, has_pin: !!pins.find((p) => p.staff_id === s.id)?.has_pin }))
    },
    customerPage: (token) => rpc('customer_page', { p_token: token }),
    submitReview: (token, rating, comment) => rpc('submit_review', { p_token: token, p_rating: rating, p_comment: comment }),
    importLegacy: async (rows, commit) => rpc('import_legacy', { p_branch_id: await branchId(), p_rows: rows, p_commit: commit }),
    confirmConsent: async (customerId) => { await rpc('confirm_consent', { p_customer_id: customerId }) },
    reissuePageToken: (customerId) => rpc('reissue_page_token', { p_customer_id: customerId }),
    startOnlinePayment: (saleId) => invoke('payment-create', { sale_id: saleId }),
    async payAtCounterInstead(saleId, method) { await rpc('pay_at_counter_instead', { p_sale_id: saleId, p_method: method }) },
    async createPackageType(p) { must(await sb.from('package_types').insert(p)) },
    async createService(sv) { must(await sb.from('services').insert(sv)) },
    async promotions() { return must(await sb.from('promotions').select('id, title, details, starts_on, ends_on, active').order('active', { ascending: false }).order('ends_on', { ascending: false })) },
    async createPromotion(p) { must(await sb.from('promotions').insert(p)) },
    async updatePromotion(id, patch) { must(await sb.from('promotions').update(patch).eq('id', id)) },
    async reviews() {
      const rows = must<any[]>(await sb.from('reviews').select('id, created_at, rating, comment, customers(full_name)').order('created_at', { ascending: false }).limit(50))
      return rows.map((r) => ({ id: r.id, created_at: r.created_at, rating: r.rating, comment: r.comment, customer: (r.customers?.full_name ?? '').split(' ')[0] || null }))
    },
    async exportData() {
      const customers = must<any[]>(await sb.from('customers').select('full_name, phone, created_at, consent_source, legacy_ref').order('full_name'))
      const cars = must<any[]>(await sb.from('vehicles').select('plate, brand_model, body_type, active, customers(full_name, phone)').order('plate'))
      const pk = must<any[]>(await sb.from('customer_packages').select('name, uses_total, uses_remaining, expires_at, customers(full_name, phone), vehicles(plate)'))
      return [
        { name: 'customers', rows: customers },
        { name: 'cars', rows: cars.map(({ customers: c, ...v }) => ({ ...v, customer: c?.full_name, phone: c?.phone })) },
        { name: 'packages', rows: pk.map(({ customers: c, vehicles: v, name, ...p }) => ({ customer: c?.full_name, phone: c?.phone, package: name, ...p, named_car: v?.plate ?? null })) },
      ]
    },
    async branches() { return must(await sb.from('branches').select('id, name').order('is_hq', { ascending: false }).order('name')) },
    async inviteStaff(i) { await invoke('staff-admin', { action: 'invite', ...i }) },
    async updateStaff(id, i) { const r = await invoke<any>('staff-admin', { action: 'update', staff_id: id, ...i }); return r?.warning ?? null },
    async resetStaffPin(id) { await rpc('reset_staff_pin', { p_staff_id: id }) },
    async setMyPin(pin) { await rpc('set_my_approval_pin', { p_pin: pin }) },
    async setSizePrice(kind, id, body, price_sen) {
      const col = kind === 'package' ? 'package_type_id' : 'service_id'
      if (price_sen == null) must(await sb.from('size_prices').delete().eq(col, id).eq('body_type', body))
      else must(await sb.from('size_prices').upsert({ [col]: id, body_type: body, price_sen }, { onConflict: `${col},body_type` }))
    },
    async jobs() {
      const since = new Date(Date.now() - 24 * 3600e3).toISOString()
      const rows = must<any[]>(await sb.from('wash_jobs')
        .select('id, plate, services, status, bay, washer, notes, created_at, started_at, ready_at, collected_at, customers(full_name, phone, page_token)')
        .or(`status.in.(waiting,washing,ready),created_at.gte.${since}`).order('created_at'))
      return rows.map(({ customers: c, ...j }) => ({ ...j, customer: c?.full_name ?? null, phone: c?.phone ?? null, page_token: c?.page_token ?? null }))
    },
    queueStats: async () => rpc('queue_stats', { p_branch_id: await branchId() }),
    checkIn: async (i) => rpc('check_in_car', { p_branch_id: await branchId(), p_plate: i.plate, p_services: i.services, p_bay: i.bay ?? null, p_notes: i.notes ?? null, p_sale_id: i.sale_id ?? null }),
    async setJobStatus(id, status, washer) { await rpc('set_job_status', { p_job_id: id, p_status: status, p_bay: null, p_washer: washer ?? null }) },
    async dayClosing(day) {
      const b = await branchId()
      const expected = await rpc('expected_cash', { p_branch_id: b, p_day: day })
      const rows = must<any[]>(await sb.from('day_closings').select('counted_cash_sen, variance_sen, note, closed_at, staff(full_name)').eq('branch_id', b).eq('business_day', day).limit(1))
      const c = rows[0]
      return { expected_cash_sen: expected, closing: c ? { counted_cash_sen: c.counted_cash_sen, variance_sen: c.variance_sen, note: c.note, closed_at: c.closed_at, closed_by: c.staff?.full_name ?? null } : null }
    },
    async closeDay(day, counted_sen, note) { await rpc('close_day', { p_branch_id: await branchId(), p_day: day, p_counted_cash_sen: counted_sen, p_note: note || null }) },

    // ---- Phase 2: customer page
    customerShop: (token) => rpc('customer_shop', { p_token: token }),
    customerBuyPackage: (token, packageTypeId, vehicleId) => invoke('customer-checkout', { token, package_type_id: packageTypeId, vehicle_id: vehicleId }),
    customerPurchases: async (token) => (await rpc('customer_purchases', { p_token: token })) ?? [],
    async setMarketingPreference(token, optIn) { await rpc('set_marketing_preference', { p_token: token, p_opt_in: optIn }) },
    customerChat: async (token) => (await rpc('customer_chat', { p_token: token })) ?? [],
    async customerSendMessage(token, body) { await rpc('customer_send_message', { p_token: token, p_body: body }) },

    // ---- Phase 2: staff
    async setCustomerMarketing(customerId, optIn) { await rpc('set_customer_marketing', { p_customer_id: customerId, p_opt_in: optIn }) },
    chatThreads: async () => (await rpc('chat_threads')) ?? [],
    chatThread: async (customerId) => (await rpc('chat_thread', { p_customer_id: customerId })) ?? [],
    async staffReply(customerId, body) { await rpc('staff_reply', { p_customer_id: customerId, p_body: body }) },
    marketingAudience: async (segment, days) => (await rpc('marketing_audience', { p_segment: segment, p_days: days })) ?? [],
    createCampaign: (name, segment, days, message) => rpc('create_campaign', { p_name: name, p_segment: segment, p_days: days, p_message: message }),
    async campaigns() {
      const rows = must<any[]>(await sb.from('campaigns').select('id, name, segment, message, created_at, campaign_recipients(status)').order('created_at', { ascending: false }))
      return rows.map(({ campaign_recipients: r = [], ...k }) => {
        const n = (st: string) => r.filter((x: any) => x.status === st).length
        return { ...k, total: r.length, sent: n('sent'), skipped: n('skipped'), failed: n('failed'), pending: n('pending') }
      })
    },
    async campaignRecipients(id) {
      const rows = must<any[]>(await sb.from('campaign_recipients').select('customer_id, phone, status, error, customers(full_name, page_token)').eq('campaign_id', id))
      return rows.map(({ customers: c, ...r }) => ({ ...r, full_name: c?.full_name ?? '', page_token: c?.page_token ?? '' })).sort((a, b) => a.full_name.localeCompare(b.full_name))
    },
    async markRecipient(campaignId, customerId, status) { await rpc('mark_recipient', { p_campaign_id: campaignId, p_customer_id: customerId, p_status: status }) },
    sendCampaignApi: (campaignId) => invoke('whatsapp-send', { campaign_id: campaignId }),
    async cameras() { return must(await sb.from('cameras').select('id, name, direction, auto_queue, active').order('direction').order('name')) },
    async addCamera(c) { must(await sb.from('cameras').insert({ ...c, branch_id: await branchId() })) },
    async updateCamera(id, patch) { must(await sb.from('cameras').update(patch).eq('id', id)) },
    async sightings(day) {
      const [from, to] = dayRange(day)
      const rows = must<any[]>(await sb.from('vehicle_sightings').select('id, direction, plate, confidence, seen_at, outcome, cameras(name), customers(full_name)')
        .gte('seen_at', from).lt('seen_at', to).order('seen_at', { ascending: false }).limit(200))
      return rows.map(({ cameras: c, customers: cu, ...v }) => ({ ...v, camera: c?.name ?? '', customer: cu?.full_name ?? null }))
    },
    cameraExceptions: async (day) => (await rpc('camera_exceptions', { p_branch_id: await branchId(), p_day: day })) ?? [],
    cameraWebhookUrl: (cameraId) => `${url.replace(/\/$/, '')}/functions/v1/anpr-webhook?camera=${cameraId}&key=<ANPR_WEBHOOK_KEY>`,
    async jobPhotos(jobId) {
      const rows = must<any[]>(await sb.from('job_photos').select('id, stage, storage_path, note, taken_at').eq('job_id', jobId).order('taken_at'))
      if (!rows.length) return []
      const { data } = await sb.storage.from('job-photos').createSignedUrls(rows.map((r) => r.storage_path), 3600)
      return rows.map((r, i) => ({ id: r.id, stage: r.stage, note: r.note, taken_at: r.taken_at, url: data?.[i]?.signedUrl ?? '' }))
    },
    async addJobPhoto(jobId, stage, file, note) {
      const path = `${jobId}/${crypto.randomUUID()}.jpg`
      const { error } = await sb.storage.from('job-photos').upload(path, file, { contentType: file.type || 'image/jpeg', upsert: false })
      if (error) throw new Error(error.message)
      await rpc('add_job_photo', { p_job_id: jobId, p_stage: stage, p_path: path, p_note: note || null })
    },
    async requestPasswordReset(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: typeof location !== 'undefined' ? location.origin : undefined })
      if (error) throw new Error(error.message)
    },
    async setPassword(password) {
      const { error } = await sb.auth.updateUser({ password })
      if (error) throw new Error(error.message)
      if (typeof location !== 'undefined') history.replaceState(null, '', location.pathname)
    },
    passwordSetupNeeded: typeof location !== 'undefined' && /type=(invite|recovery)/.test(location.hash),
  }
  return api
}
