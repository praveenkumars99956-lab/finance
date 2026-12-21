import { supabase } from './supabase'
import { writeAuditLog } from './auditLog'
import { getCurrentWorkspaceId } from './workspaces'
import { calculateLtv, canTransitionNoc, canTransitionRecovery } from '../utils/autoFinanceCalc'

export { calculateLtv, canTransitionNoc, canTransitionRecovery }

const VEHICLE_SELECT = `
  id, workspace_id, customer_id, finance_record_id,
  vin, registration_number, registration_state, chassis_number, engine_number,
  make, model, variant, manufacture_year, color, vehicle_type, fuel_type,
  asset_status, acquired_on, acquisition_cost, acquisition_source, odometer_km,
  no_fine_no_case, challan_status, challan_reference,
  aadhar_number, aadhar_verification_status,
  mparivahan_reference, mparivahan_verification_status,
  rc_book_verification_status, rc_finance_bank_name, rc_customer_match, rc_bank_name_match,
  document_submission_status, endorsement_status,
  notes, is_active, created_at, updated_at
`

export function isAutoFinanceSchemaMissingError(error) {
  const msg = String(error?.message || '').toLowerCase()
  const code = String(error?.code || '')
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('schema cache') && msg.includes('auto_')) ||
    (msg.includes('relation') && msg.includes('auto_') && msg.includes('does not exist')) ||
    (msg.includes("could not find the table") && msg.includes('auto_'))
  )
}

export async function isAutoFinanceEnabled() {
  let workspaceId = null
  try { workspaceId = await getCurrentWorkspaceId() } catch { /* ignore */ }
  let q = supabase.from('app_settings').select('id, workspace_id, auto_finance_enabled').limit(1)
  if (workspaceId) q = q.eq('workspace_id', workspaceId)
  const { data, error } = await q.maybeSingle()
  if (error) {
    // Column may not exist before migration; treat as disabled (non-breaking).
    const msg = String(error?.message || '').toLowerCase()
    if (error.code === '42703' || msg.includes('auto_finance_enabled')) return { enabled: false, settingsId: null, workspaceId, error: null }
    return { enabled: false, settingsId: null, workspaceId, error }
  }
  return { enabled: Boolean(data?.auto_finance_enabled), settingsId: data?.id || null, workspaceId: data?.workspace_id || workspaceId, error: null }
}

export async function setAutoFinanceEnabled(enabled, { settingsId = null, workspaceId = null } = {}) {
  let targetId = settingsId
  let targetWorkspaceId = workspaceId
  if (!targetWorkspaceId) {
    try { targetWorkspaceId = await getCurrentWorkspaceId() } catch { /* ignore */ }
  }

  if (!targetId) {
    let q = supabase.from('app_settings').select('id, workspace_id').limit(1)
    if (targetWorkspaceId) q = q.eq('workspace_id', targetWorkspaceId)
    const { data, error } = await q.maybeSingle()
    if (error) return { error }
    targetId = data?.id || null
    targetWorkspaceId = targetWorkspaceId || data?.workspace_id || null
  }

  const patch = { auto_finance_enabled: Boolean(enabled), updated_at: new Date().toISOString() }

  if (targetId) {
    let q = supabase.from('app_settings').update(patch).eq('id', targetId)
    if (targetWorkspaceId) q = q.eq('workspace_id', targetWorkspaceId)
    const { error } = await q
    if (!error) {
      await writeAuditLog({ action: 'auto_finance_flag_changed', entityType: 'app_settings', entityId: targetId, details: { auto_finance_enabled: Boolean(enabled) } })
    }
    return { error }
  }

  // No settings row yet: create minimal row so the flag persists (additive, workspace-scoped).
  if (!targetWorkspaceId) return { error: new Error('Workspace not found. Open Settings once, then enable Auto Finance.') }
  const { data, error } = await supabase
    .from('app_settings')
    .insert({ ...patch, workspace_id: targetWorkspaceId })
    .select('id')
    .single()
  if (!error && data?.id) {
    await writeAuditLog({ action: 'auto_finance_flag_changed', entityType: 'app_settings', entityId: data.id, details: { auto_finance_enabled: Boolean(enabled), created_settings_row: true } })
  }
  return { error }
}

const VEHICLE_SELECT_FALLBACK = `
  id, workspace_id, customer_id, finance_record_id,
  vin, registration_number, registration_state, chassis_number, engine_number,
  make, model, variant, manufacture_year, color, vehicle_type, fuel_type,
  asset_status, acquired_on, acquisition_cost, acquisition_source, odometer_km,
  notes, is_active, created_at, updated_at
`

export async function listAutoVehicles({ limit = 200 } = {}) {
  const primary = await supabase
    .from('auto_vehicles')
    .select(VEHICLE_SELECT)
    .eq('is_active', true)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (!primary.error) return primary
  const msg = String(primary.error?.message || '').toLowerCase()
  if (primary.error?.code === '42703' || msg.includes('does not exist') || msg.includes('column')) {
    return supabase
      .from('auto_vehicles')
      .select(VEHICLE_SELECT_FALLBACK)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(limit)
  }
  return primary
}

export async function createAutoVehicle(payload) {
  const record = normalizeVehiclePayload(payload)
  const { data, error } = await supabase
    .from('auto_vehicles')
    .insert(record)
    .select(VEHICLE_SELECT)
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_vehicle_created', entityType: 'auto_vehicle', entityId: data.id, details: { vin: data.vin, registration_number: data.registration_number } })
  }
  return { data, error }
}

export async function updateAutoVehicle(id, payload) {
  const record = { ...normalizeVehiclePayload(payload), updated_at: new Date().toISOString() }
  const { data, error } = await supabase
    .from('auto_vehicles')
    .update(record)
    .eq('id', id)
    .select(VEHICLE_SELECT)
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_vehicle_updated', entityType: 'auto_vehicle', entityId: data.id, details: { vin: data.vin, status: data.asset_status } })
  }
  return { data, error }
}

export async function createLtvEvaluation(payload) {
  const calc = calculateLtv(payload)
  const row = {
    vehicle_id: payload.vehicleId,
    finance_record_id: payload.financeRecordId || null,
    vehicle_value: calc.vehicleValue,
    loan_amount: calc.loanAmount,
    down_payment: calc.downPayment,
    margin_amount: payload.marginAmount ?? null,
    ltv_ratio: calc.ltvRatio,
    risk_band: calc.riskBand,
    valuation_source: payload.valuationSource || null,
    valuation_date: payload.valuationDate || null
  }
  const { data, error } = await supabase.from('auto_ltv_evaluations').insert(row).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_ltv_evaluated', entityType: 'auto_ltv_evaluation', entityId: data.id, details: { vehicle_id: row.vehicle_id, ltv_ratio: row.ltv_ratio, risk_band: row.risk_band } })
  }
  return { data, error, calc }
}

export async function createNocRequest(payload) {
  const row = {
    vehicle_id: payload.vehicleId,
    finance_record_id: payload.financeRecordId || null,
    status: 'requested',
    requested_at: new Date().toISOString(),
    remarks: payload.remarks || null
  }
  const { data, error } = await supabase.from('auto_noc_requests').insert(row).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_noc_requested', entityType: 'auto_noc_request', entityId: data.id, details: { vehicle_id: row.vehicle_id, status: row.status } })
  }
  return { data, error }
}

export async function transitionNocStatus(request, nextStatus, note = '') {
  const from = String(request?.status || '')
  const to = String(nextStatus || '')
  if (!canTransitionNoc(from, to)) {
    return { data: null, error: new Error(`Invalid NOC transition: ${from} -> ${to}`) }
  }
  const patch = { status: to, updated_at: new Date().toISOString(), remarks: note || request?.remarks || null }
  const now = new Date().toISOString()
  if (to === 'approved') patch.approved_at = now
  if (to === 'generated') { patch.generated_at = now; patch.document_ref = request?.document_ref || `NOC-${request?.id}-${Date.now()}` }
  if (to === 'issued') patch.issued_at = now
  if (to === 'rejected') patch.rejected_reason = note || null
  const { data, error } = await supabase.from('auto_noc_requests').update(patch).eq('id', request.id).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_noc_transition', entityType: 'auto_noc_request', entityId: data.id, details: { from, to, note } })
  }
  return { data, error }
}

export async function listInsuranceAlerts({ daysAhead = 30 } = {}) {
  const until = new Date()
  until.setDate(until.getDate() + Math.max(0, Number(daysAhead) || 0))
  return supabase
    .from('auto_insurance_policies')
    .select('id, vehicle_id, insurer_name, policy_number, expiry_date, status, auto_vehicles(id, registration_number, vin, make, model)')
    .eq('status', 'active')
    .lte('expiry_date', until.toISOString().slice(0, 10))
    .order('expiry_date', { ascending: true })
}

export async function createRecoveryCase(payload) {
  const row = {
    vehicle_id: payload.vehicleId,
    finance_record_id: payload.financeRecordId || null,
    assigned_agent_id: payload.assignedAgentId || null,
    status: 'open',
    reason: payload.reason || null,
    outcome_notes: payload.notes || null
  }
  const { data, error } = await supabase.from('auto_recovery_cases').insert(row).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_recovery_opened', entityType: 'auto_recovery_case', entityId: data.id, details: { vehicle_id: row.vehicle_id, reason: row.reason } })
    await supabase.from('auto_recovery_events').insert({ case_id: data.id, event_type: 'case_opened', notes: row.reason || null })
  }
  return { data, error }
}

export async function transitionRecoveryCase(caseRow, nextStatus, note = '') {
  const from = String(caseRow?.status || '')
  const to = String(nextStatus || '')
  if (!canTransitionRecovery(from, to)) {
    return { data: null, error: new Error(`Invalid recovery transition: ${from} -> ${to}`) }
  }
  const patch = { status: to, updated_at: new Date().toISOString(), outcome_notes: note || caseRow?.outcome_notes || null }
  if (to === 'closed' || to === 'settled' || to === 'recovered') patch.closed_at = new Date().toISOString()
  const { data, error } = await supabase.from('auto_recovery_cases').update(patch).eq('id', caseRow.id).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_recovery_transition', entityType: 'auto_recovery_case', entityId: data.id, details: { from, to, note } })
    await supabase.from('auto_recovery_events').insert({ case_id: data.id, event_type: `status_${to}`, notes: note || null })
  }
  return { data, error }
}

export async function listNocRequests(vehicleId) {
  if (!vehicleId) return { data: [], error: null }
  return supabase.from('auto_noc_requests').select('*').eq('vehicle_id', vehicleId).order('created_at', { ascending: false }).limit(20)
}

export async function saveNocRequest({ vehicleId, financeRecordId = null, reason = '' }) {
  return createNocRequest({ vehicleId, financeRecordId, remarks: reason })
}

export async function updateNocRequestStatus(requestRow, nextStatus, note = '') {
  return transitionNocStatus(requestRow, nextStatus, note)
}

export async function listInsurancePolicies(vehicleId) {
  if (!vehicleId) return { data: [], error: null }
  return supabase.from('auto_insurance_policies').select('*').eq('vehicle_id', vehicleId).order('expiry_date', { ascending: true }).limit(20)
}

export async function upsertInsurancePolicy(payload) {
  const row = {
    vehicle_id: payload.vehicleId,
    provider_name: payload.providerName || null,
    policy_number: payload.policyNumber || null,
    policy_type: payload.policyType || 'comprehensive',
    premium_amount: payload.premiumAmount === '' || payload.premiumAmount == null ? null : Number(payload.premiumAmount),
    start_date: payload.startDate || null,
    expiry_date: payload.expiryDate || null,
    status: payload.status || 'active',
    notes: payload.notes || null,
    updated_at: new Date().toISOString()
  }
  if (!row.vehicle_id) return { data: null, error: new Error('Vehicle is required') }
  if (!row.policy_number) return { data: null, error: new Error('Policy number is required') }
  const q = payload.id
    ? supabase.from('auto_insurance_policies').update(row).eq('id', payload.id)
    : supabase.from('auto_insurance_policies').insert({ ...row, created_at: new Date().toISOString() })
  const { data, error } = await q.select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: payload.id ? 'auto_insurance_updated' : 'auto_insurance_created', entityType: 'auto_insurance_policy', entityId: data.id, details: { vehicle_id: row.vehicle_id, policy_number: row.policy_number, expiry_date: row.expiry_date, status: row.status } })
  }
  return { data, error }
}

function normalizeVehiclePayload(payload = {}) {
  const vin = payload.vin ? String(payload.vin).trim().toUpperCase() : null
  return {
    customer_id: payload.customerId || null,
    finance_record_id: payload.financeRecordId || null,
    vin: vin || null,
    registration_number: payload.registrationNumber ? String(payload.registrationNumber).trim().toUpperCase() : null,
    registration_state: payload.registrationState || null,
    chassis_number: payload.chassisNumber || null,
    engine_number: payload.engineNumber || null,
    make: payload.make || null,
    model: payload.model || null,
    variant: payload.variant || null,
    manufacture_year: payload.manufactureYear ? Number(payload.manufactureYear) : null,
    color: payload.color || null,
    vehicle_type: payload.vehicleType || null,
    fuel_type: payload.fuelType || null,
    asset_status: payload.assetStatus || 'acquired',
    acquired_on: payload.acquiredOn || null,
    acquisition_cost: payload.acquisitionCost === '' || payload.acquisitionCost == null ? null : Number(payload.acquisitionCost),
    acquisition_source: payload.acquisitionSource || null,
    odometer_km: payload.odometerKm === '' || payload.odometerKm == null ? null : Number(payload.odometerKm),
    notes: payload.notes || null,
    is_active: payload.isActive !== false
  }
}
