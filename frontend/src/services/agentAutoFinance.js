import { supabase } from './supabase'
import { transitionRecoveryCase } from './autoFinance'
import {
  linkPenaltyToCease,
  listCeasePenaltyLinks,
  listRecentPenalties,
  listVerificationDocuments,
  setCeaseStatus,
  uploadVerificationDocument
} from './autoFinanceCompliance'

const AGENT_SELECT = 'id, agent_id, full_name, status, auth_user_id'

const RECOVERY_CASE_SELECT = `
  id, vehicle_id, finance_record_id, assigned_agent_id, status, reason,
  opened_at, closed_at, outcome_notes, cease_status, ceased_on, cease_reference,
  created_at, updated_at,
  auto_vehicles (
    id, registration_number, registration_state, vin, make, model,
    manufacture_year, asset_status, acquisition_cost, acquired_on, finance_record_id
  )
`.replace(/\s+/g, ' ').trim()

/**
 * Load the agent row for the signed-in auth user. Agent pages use this id to
 * scope every Auto Finance query; no admin-wide data is requested.
 */
export async function getAgentRecord(userId) {
  if (!userId) {
    return { data: null, error: new Error('Missing signed-in user') }
  }

  return supabase
    .from('agents')
    .select(AGENT_SELECT)
    .eq('auth_user_id', userId)
    .maybeSingle()
}

/**
 * List only the recovery cases assigned to this agent. The nested vehicle
 * projection uses foundation columns only, so it keeps working before the
 * later KYC/verification migrations are applied.
 */
export async function listAssignedRecoveryCases({ agentId, limit = 200 } = {}) {
  if (!agentId) {
    return { data: [], error: null }
  }

  const { data, error } = await supabase
    .from('auto_recovery_cases')
    .select(RECOVERY_CASE_SELECT)
    .eq('assigned_agent_id', agentId)
    .order('opened_at', { ascending: false })
    .limit(limit)

  if (error) {
    return { data: [], error }
  }

  return { data: data || [], error: null }
}

function ensureAssignedCase(caseRow, agentId) {
  if (!caseRow?.id) {
    return new Error('A recovery case is required')
  }
  if (!agentId || String(caseRow.assigned_agent_id) !== String(agentId)) {
    return new Error('This recovery case is not assigned to you')
  }
  return null
}

export async function listAssignedCaseEvents(caseId, { limit = 20 } = {}) {
  if (!caseId) return { data: [], error: null }

  return supabase
    .from('auto_recovery_events')
    .select('id, case_id, event_type, event_at, notes')
    .eq('case_id', caseId)
    .order('event_at', { ascending: false })
    .limit(limit)
}

export function listAssignedVehicleDocuments(caseRow, agentId) {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: [], error: assignmentError })
  return listVerificationDocuments(caseRow.vehicle_id)
}

export function listAssignedCasePenalties(caseRow, agentId) {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: [], error: assignmentError })
  return listRecentPenalties({
    vehicleId: caseRow.vehicle_id,
    financeRecordId: caseRow.finance_record_id || null
  })
}

export function listAssignedCeasePenaltyLinks(caseRow, agentId) {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: [], error: assignmentError })
  return listCeasePenaltyLinks(caseRow.id)
}

export function updateAssignedCeaseStatus(caseRow, agentId, status, options = {}) {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: null, error: assignmentError })
  return setCeaseStatus(caseRow.id, status, options)
}

export function updateAssignedRecoveryStatus(caseRow, agentId, nextStatus, note = '') {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: null, error: assignmentError })
  return transitionRecoveryCase(caseRow, nextStatus, note)
}

export function uploadAssignedVehicleDocument(caseRow, agentId, { documentType, file }) {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: null, error: assignmentError })
  if (!file) return Promise.resolve({ data: null, error: new Error('Choose a file first') })
  return uploadVerificationDocument({
    vehicleId: caseRow.vehicle_id,
    documentType,
    file
  })
}

export function linkAssignedCasePenalty(caseRow, agentId, penaltyLedgerId, notes = '') {
  const assignmentError = ensureAssignedCase(caseRow, agentId)
  if (assignmentError) return Promise.resolve({ data: null, error: assignmentError })
  if (!penaltyLedgerId) {
    return Promise.resolve({ data: null, error: new Error('Select a penalty first') })
  }
  return linkPenaltyToCease(caseRow.id, penaltyLedgerId, notes)
}
