import { supabase } from './supabase'
import { writeAuditLog } from './auditLog'
import { getCurrentWorkspaceId } from './workspaces'
import { buildFlexibleRepaymentSchedule, calculateCommission, computePenalty } from '../utils/autoFinanceCalc'

const BUCKET = 'auto-finance-documents'
const SIGNED_URL_SECONDS = 60 * 60 * 24 * 7

async function withSignedUrl(doc) {
  if (!doc?.storage_path) return doc
  const { data } = await supabase.storage.from(BUCKET).createSignedUrl(doc.storage_path, SIGNED_URL_SECONDS)
  return { ...doc, view_url: data?.signedUrl || null }
}

function normalizeVerificationPayload(payload = {}) {
  return {
    registration_number: payload.registrationNumber ? String(payload.registrationNumber).trim().toUpperCase() : null,
    no_fine_no_case: Boolean(payload.noFineNoCase),
    challan_status: payload.challanStatus || 'pending',
    challan_reference: payload.challanReference || null,
    aadhar_number: payload.aadharNumber || null,
    aadhar_verification_status: payload.aadharVerificationStatus || 'pending',
    mparivahan_reference: payload.mparivahanReference || null,
    mparivahan_verification_status: payload.mparivahanVerificationStatus || 'pending',
    rc_book_verification_status: payload.rcBookVerificationStatus || 'pending',
    rc_finance_bank_name: payload.rcFinanceBankName || null,
    rc_customer_match: Boolean(payload.rcCustomerMatch),
    rc_bank_name_match: Boolean(payload.rcBankNameMatch),
    document_submission_status: payload.documentSubmissionStatus || 'pending'
  }
}

export async function saveVehicleVerification(vehicleId, payload) {
  const { data, error } = await supabase
    .from('auto_vehicles')
    .update({ ...normalizeVerificationPayload(payload), updated_at: new Date().toISOString() })
    .eq('id', vehicleId)
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_vehicle_verification_updated', entityType: 'auto_vehicle', entityId: vehicleId, details: payload })
  }
  return { data, error }
}

export async function listVerificationDocuments(vehicleId) {
  const { data, error } = await supabase
    .from('auto_verification_documents')
    .select('*')
    .eq('vehicle_id', vehicleId)
    .order('document_type', { ascending: true })
  if (error || !data?.length) return { data: data || [], error }
  const enriched = await Promise.all(data.map(withSignedUrl))
  return { data: enriched, error: null }
}

export async function uploadVerificationDocument({ vehicleId, documentType, file }) {
  const ext = String(file?.name || '').split('.').pop() || 'bin'
  const safeType = String(documentType || 'other').replace(/[^a-z0-9_-]/gi, '_')

  let workspaceId
  try {
    workspaceId = await getCurrentWorkspaceId()
  } catch {
    const { data: vehicle } = await supabase
      .from('auto_vehicles')
      .select('workspace_id')
      .eq('id', vehicleId)
      .maybeSingle()
    workspaceId = vehicle?.workspace_id || null
  }
  if (!workspaceId) {
    return { data: null, error: new Error('Unable to resolve workspace for document upload') }
  }

  // Storage RLS requires the workspace as the first path segment.
  const path = `${workspaceId}/${vehicleId}/${safeType}-${Date.now()}.${ext}`
  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, file, { upsert: true, contentType: file?.type })
  if (uploadError) return { data: null, error: uploadError }

  const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS)
  const row = {
    vehicle_id: vehicleId,
    document_type: safeType,
    file_name: file?.name || null,
    file_url: signed?.signedUrl || null,
    storage_path: path,
    verification_status: 'uploaded',
    notes: null,
    updated_at: new Date().toISOString()
  }

  // The unique index is partial (rejected rows are kept as audit history), so
  // resolve an active document first and update it instead of using onConflict.
  const { data: existing, error: lookupError } = await supabase
    .from('auto_verification_documents')
    .select('id')
    .eq('vehicle_id', vehicleId)
    .eq('document_type', safeType)
    .neq('verification_status', 'rejected')
    .limit(1)
    .maybeSingle()
  if (lookupError) {
    await supabase.storage.from(BUCKET).remove([path])
    return { data: null, error: lookupError }
  }

  const result = existing?.id
    ? await supabase
        .from('auto_verification_documents')
        .update(row)
        .eq('id', existing.id)
        .select('*')
        .single()
    : await supabase
        .from('auto_verification_documents')
        .insert(row)
        .select('*')
        .single()

  if (result.error) {
    await supabase.storage.from(BUCKET).remove([path])
    return { data: null, error: result.error }
  }

  await writeAuditLog({
    action: 'auto_document_uploaded',
    entityType: 'auto_verification_document',
    entityId: result.data.id,
    details: { vehicle_id: vehicleId, document_type: safeType, path }
  })
  return { data: { ...result.data, view_url: row.file_url }, error: null }
}

export async function setDocumentVerification(documentId, status, notes = '') {
  const { data, error } = await supabase
    .from('auto_verification_documents')
    .update({ verification_status: status, notes: notes || null, verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', documentId)
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_document_verification', entityType: 'auto_verification_document', entityId: documentId, details: { status, notes } })
  }
  return { data, error }
}

export async function setEndorsementStatus(vehicleId, status, reference = '', notes = '') {
  const { data, error } = await supabase
    .from('auto_vehicles')
    .update({ endorsement_status: status, updated_at: new Date().toISOString() })
    .eq('id', vehicleId)
    .select('id, endorsement_status, finance_record_id')
    .single()
  if (error) return { data, error }

  const { data: hypothecation } = await supabase
    .from('auto_hypothecation_records')
    .select('id')
    .eq('vehicle_id', vehicleId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const patch = {
    endorsement_status: status,
    noc_reference: reference || null,
    remarks: notes || null
  }
  if (hypothecation?.id) {
    await supabase.from('auto_hypothecation_records').update(patch).eq('id', hypothecation.id)
  } else {
    await supabase.from('auto_hypothecation_records').insert({
      vehicle_id: vehicleId,
      finance_record_id: data.finance_record_id || null,
      hypothecation_status: status === 'Cleared' ? 'released' : 'active',
      ...patch
    })
  }

  await supabase.from('auto_endorsement_history').insert({ vehicle_id: vehicleId, status, reference: reference || null, notes: notes || null })
  await writeAuditLog({
    action: 'auto_endorsement_status_changed',
    entityType: 'auto_vehicle',
    entityId: vehicleId,
    details: { status, reference, notes }
  })
  return { data, error: null }
}

export async function listEndorsementHistory(vehicleId) {
  return supabase
    .from('auto_endorsement_history')
    .select('id, status, changed_at, reference, notes')
    .eq('vehicle_id', vehicleId)
    .order('changed_at', { ascending: false })
    .limit(50)
}

export async function saveCommissionLoan(payload) {
  const principal = payload.principal ?? payload.principalAmount
  const ratePerLakh = payload.ratePerLakh ?? payload.commissionRatePerLakh
  const installments = payload.installments ?? payload.installmentCount
  const startDate = payload.startDate || new Date().toISOString().slice(0, 10)
  const calc = calculateCommission({ principal, ratePerLakh, installments })
  const row = {
    finance_record_id: payload.financeRecordId || null,
    vehicle_id: payload.vehicleId || null,
    customer_id: payload.customerId || null,
    principal_amount: calc.principal,
    commission_rate_per_lakh: calc.ratePerLakh,
    commission_amount: calc.commissionAmount,
    installment_count: calc.installments,
    installment_amount: calc.installmentAmount,
    start_date: startDate,
    notes: payload.notes || null
  }
  const { data, error } = await supabase.from('auto_commission_loans').insert(row).select('*').single()
  if (error) return { data, error, calc }

  const schedule = buildFlexibleRepaymentSchedule({
    principal: calc.principal + calc.commissionAmount,
    interestRate: 0,
    installments: calc.installments,
    installmentAmount: calc.installmentAmount,
    scheduleType: 'monthly',
    startDate
  })
  const installmentRows = schedule.map((item) => ({
    ...item,
    commission_loan_id: data.id,
    vehicle_id: payload.vehicleId || null
  }))
  const { error: installmentsError } = await supabase.from('auto_commission_installments').insert(installmentRows)
  if (installmentsError) return { data, error: installmentsError, calc }

  await writeAuditLog({
    action: 'auto_commission_loan_created',
    entityType: 'auto_commission_loan',
    entityId: data.id,
    details: { commission_amount: data.commission_amount, installments: installmentRows.length }
  })
  return { data, error: null, calc, installments: installmentRows }
}

export async function listCommissionLoans(vehicleId) {
  if (!vehicleId) return { data: [], error: null }
  return supabase
    .from('auto_commission_loans')
    .select('*')
    .eq('vehicle_id', vehicleId)
    .order('created_at', { ascending: false })
    .limit(20)
}

export async function listCommissionInstallments(commissionLoanId) {
  if (!commissionLoanId) return { data: [], error: null }
  return supabase
    .from('auto_commission_installments')
    .select('*')
    .eq('commission_loan_id', commissionLoanId)
    .order('installment_number', { ascending: true })
}

export async function updateCommissionInstallment(installmentId, paidAmount, paymentStatus = 'partial', options = {}) {
  const patch = {
    paid_amount: Number(paidAmount) || 0,
    payment_status: paymentStatus,
    updated_at: new Date().toISOString()
  }
  if (options.adjustmentFromId) patch.adjusted_from_id = options.adjustmentFromId
  if (options.adjustmentReason) patch.adjustment_reason = options.adjustmentReason
  if (options.dueDate) patch.due_date = options.dueDate
  if (options.dueAmount !== undefined && options.dueAmount !== null && options.dueAmount !== '') patch.due_amount = Number(options.dueAmount)

  const { data, error } = await supabase
    .from('auto_commission_installments')
    .update(patch)
    .eq('id', installmentId)
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({
      action: 'auto_commission_installment_updated',
      entityType: 'auto_commission_installment',
      entityId: installmentId,
      details: { paid_amount: data.paid_amount, payment_status: data.payment_status }
    })
  }
  return { data, error }
}

export async function listRepaymentTerms({ financeRecordId }) {
  if (!financeRecordId) return { data: [], error: null }
  return supabase
    .from('auto_repayment_terms')
    .select('*')
    .eq('finance_record_id', financeRecordId)
    .order('version', { ascending: false })
}

export async function saveRepaymentTerms(payload) {
  const financeRecordId = payload.financeRecordId || null
  const schedule = buildFlexibleRepaymentSchedule(payload)
  const { data: existing, error: existingError } = await supabase
    .from('auto_repayment_terms')
    .select('id, version')
    .eq('finance_record_id', financeRecordId)
    .order('version', { ascending: false })
    .limit(1)
  if (existingError) return { data: null, error: existingError }

  const row = {
    finance_record_id: financeRecordId,
    schedule_type: payload.scheduleType || 'monthly',
    installment_count: payload.installments ? Number(payload.installments) : null,
    installment_amount: payload.installmentAmount === '' || payload.installmentAmount == null ? null : Number(payload.installmentAmount),
    interest_rate: payload.interestRate === '' || payload.interestRate == null ? null : Number(payload.interestRate),
    balloon_amount: payload.balloonAmount === '' || payload.balloonAmount == null ? 0 : Number(payload.balloonAmount),
    grace_days: payload.graceDays === '' || payload.graceDays == null ? 0 : Number(payload.graceDays),
    adjustment_reason: payload.adjustmentReason || null,
    effective_from: payload.effectiveFrom || new Date().toISOString().slice(0, 10),
    version: (existing?.[0]?.version || 0) + 1,
    previous_terms_id: existing?.[0]?.id || null,
    status: 'active'
  }
  const { data: terms, error } = await supabase.from('auto_repayment_terms').insert(row).select('*').single()
  if (error) return { data: null, error }

  if (row.previous_terms_id) {
    await supabase.from('auto_repayment_terms').update({ status: 'superseded' }).eq('id', row.previous_terms_id)
  }

  const installments = schedule.map((item) => ({
    ...item,
    terms_id: terms.id,
    vehicle_id: payload.vehicleId || null,
    finance_record_id: financeRecordId
  }))
  const { error: installmentsError } = await supabase.from('auto_repayment_installments').insert(installments)
  if (installmentsError) return { data: terms, error: installmentsError }

  await writeAuditLog({ action: 'auto_repayment_terms_saved', entityType: 'auto_repayment_terms', entityId: terms.id, details: { finance_record_id: financeRecordId, version: row.version, schedule_type: row.schedule_type } })
  return { data: terms, error: null, schedule }
}

export async function listRepaymentInstallments(termsId) {
  if (!termsId) return { data: [], error: null }
  return supabase
    .from('auto_repayment_installments')
    .select('*')
    .eq('terms_id', termsId)
    .order('installment_number', { ascending: true })
}

export async function updateInstallmentPayment(installmentId, paidAmount, paymentStatus = 'partial', options = {}) {
  const patch = {
    paid_amount: Number(paidAmount) || 0,
    payment_status: paymentStatus,
    updated_at: new Date().toISOString()
  }
  if (options.adjustmentFromId) patch.adjusted_from_id = options.adjustmentFromId
  if (options.adjustmentReason) patch.adjustment_reason = options.adjustmentReason
  if (options.dueDate) patch.due_date = options.dueDate
  if (options.dueAmount !== undefined && options.dueAmount !== null && options.dueAmount !== '') patch.due_amount = Number(options.dueAmount)

  const { data, error } = await supabase
    .from('auto_repayment_installments')
    .update(patch)
    .eq('id', installmentId)
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({
      action: 'auto_installment_payment_updated',
      entityType: 'auto_repayment_installment',
      entityId: installmentId,
      details: { paid_amount: data.paid_amount, payment_status: data.payment_status, adjustment_reason: patch.adjustment_reason }
    })
  }
  return { data, error }
}

export async function listPenaltyRules() {
  return supabase.from('auto_penalty_rules').select('*').eq('is_active', true).order('name', { ascending: true })
}

export async function savePenaltyRule(payload) {
  const row = {
    name: payload.name,
    applies_to: payload.appliesTo || 'overdue',
    calc_type: payload.calcType || 'flat',
    value: Number(payload.value) || 0,
    grace_days: Number(payload.graceDays) || 0,
    cap_amount: payload.capAmount === '' || payload.capAmount == null ? null : Number(payload.capAmount),
    is_active: payload.isActive !== false
  }
  const { data, error } = await supabase.from('auto_penalty_rules').insert(row).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_penalty_rule_created', entityType: 'auto_penalty_rule', entityId: data.id, details: row })
  }
  return { data, error }
}

export async function accruePenalty(payload) {
  const { data: rule, error: ruleError } = await supabase
    .from('auto_penalty_rules')
    .select('*')
    .eq('id', payload.ruleId)
    .maybeSingle()
  if (ruleError) return { data: null, error: ruleError }
  if (!rule) return { data: null, error: new Error('Penalty rule not found') }

  const dueDate = payload.dueDate || null
  const asOfDate = payload.asOfDate || new Date().toISOString().slice(0, 10)
  const daysOverdue = payload.daysOverdue != null
    ? Number(payload.daysOverdue)
    : dueDate
      ? Math.max(0, Math.floor((new Date(`${asOfDate}T00:00:00Z`) - new Date(`${dueDate}T00:00:00Z`)) / 86400000))
      : 0

  const result = computePenalty({
    calcType: rule.calc_type,
    value: rule.value,
    daysOverdue,
    baseAmount: payload.baseAmount,
    graceDays: rule.grace_days,
    capAmount: rule.cap_amount
  })

  const row = {
    finance_record_id: payload.financeRecordId || null,
    vehicle_id: payload.vehicleId || null,
    rule_id: rule.id,
    due_date: dueDate,
    as_of_date: asOfDate,
    days_overdue: daysOverdue,
    base_amount: result.baseAmount,
    penalty_amount: result.penaltyAmount,
    status: 'accrued'
  }
  const { data, error } = await supabase.from('auto_penalty_ledger').insert(row).select('*').single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_penalty_accrued', entityType: 'auto_penalty_ledger', entityId: data.id, details: { penalty_amount: data.penalty_amount, rule_id: rule.id } })
  }
  return { data, error, result }
}

export async function waivePenalty(penaltyId, reason = '') {
  const { data, error } = await supabase
    .from('auto_penalty_ledger')
    .update({ status: 'waived', waiver_reason: reason || null, waived_at: new Date().toISOString() })
    .eq('id', penaltyId)
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_penalty_waived', entityType: 'auto_penalty_ledger', entityId: penaltyId, details: { reason } })
  }
  return { data, error }
}

export async function listRecentPenalties({ limit = 50, vehicleId = null, financeRecordId = null } = {}) {
  let query = supabase
    .from('auto_penalty_ledger')
    .select('id, finance_record_id, vehicle_id, rule_id, due_date, as_of_date, days_overdue, base_amount, penalty_amount, status, waiver_reason')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (vehicleId) query = query.eq('vehicle_id', vehicleId)
  if (financeRecordId) query = query.eq('finance_record_id', financeRecordId)
  return query
}

export async function listAutoFinanceAgents() {
  return supabase
    .from('agents')
    .select('id, agent_id, full_name, status')
    .eq('status', 'active')
    .order('full_name', { ascending: true })
}

export async function listRecoveryCases(vehicleId) {
  if (!vehicleId) return { data: [], error: null }
  return supabase
    .from('auto_recovery_cases')
    .select('*, assigned_agent:agents(id, agent_id, full_name)')
    .eq('vehicle_id', vehicleId)
    .order('created_at', { ascending: false })
}

export async function createRecoveryCaseForVehicle({ vehicleId, financeRecordId = null, reason = '', assignedAgentId = null }) {
  const row = {
    vehicle_id: vehicleId,
    finance_record_id: financeRecordId,
    status: 'open',
    reason: reason || null,
    assigned_agent_id: assignedAgentId || null
  }
  const { data, error } = await supabase.from('auto_recovery_cases').insert(row).select('*, assigned_agent:agents(id, agent_id, full_name)').single()
  if (!error && data) {
    await supabase.from('auto_recovery_events').insert({ case_id: data.id, event_type: 'case_opened', notes: reason || null })
    await writeAuditLog({
      action: 'auto_recovery_opened',
      entityType: 'auto_recovery_case',
      entityId: data.id,
      details: { vehicle_id: vehicleId, reason, assigned_agent_id: assignedAgentId || null }
    })
  }
  return { data, error }
}

export async function assignRecoveryCase(caseId, assignedAgentId = null) {
  const { data, error } = await supabase
    .from('auto_recovery_cases')
    .update({ assigned_agent_id: assignedAgentId || null, updated_at: new Date().toISOString() })
    .eq('id', caseId)
    .select('*, assigned_agent:agents(id, agent_id, full_name)')
    .single()
  if (!error && data) {
    await writeAuditLog({
      action: 'auto_recovery_assigned',
      entityType: 'auto_recovery_case',
      entityId: caseId,
      details: { assigned_agent_id: assignedAgentId || null }
    })
  }
  return { data, error }
}

export async function setCeaseStatus(caseId, status, { ceasedOn = null, reference = '', notes = '' } = {}) {
  const patch = { cease_status: status, updated_at: new Date().toISOString() }
  if (status === 'ceased') {
    patch.ceased_on = ceasedOn || new Date().toISOString().slice(0, 10)
    patch.cease_reference = reference || null
  }
  const { data, error } = await supabase
    .from('auto_recovery_cases')
    .update(patch)
    .eq('id', caseId)
    .select('*')
    .single()
  if (error) return { data, error }
  await supabase.from('auto_recovery_events').insert({ case_id: caseId, event_type: `cease_${status}`, notes: notes || null })
  await writeAuditLog({ action: 'auto_cease_status_changed', entityType: 'auto_recovery_case', entityId: caseId, details: { status, reference, notes } })
  return { data, error: null }
}

export async function linkPenaltyToCease(recoveryCaseId, penaltyLedgerId, notes = '') {
  const { data, error } = await supabase
    .from('auto_cease_penalty_links')
    .insert({ recovery_case_id: recoveryCaseId, penalty_ledger_id: penaltyLedgerId, notes: notes || null })
    .select('*')
    .single()
  if (!error && data) {
    await writeAuditLog({ action: 'auto_cease_penalty_linked', entityType: 'auto_cease_penalty_link', entityId: data.id, details: { recovery_case_id: recoveryCaseId, penalty_ledger_id: penaltyLedgerId } })
  }
  return { data, error }
}

export async function listCeasePenaltyLinks(caseId) {
  if (!caseId) return { data: [], error: null }
  return supabase
    .from('auto_cease_penalty_links')
    .select('id, penalty_ledger_id, notes, linked_at, auto_penalty_ledger(penalty_amount, status, due_date, as_of_date)')
    .eq('recovery_case_id', caseId)
}
