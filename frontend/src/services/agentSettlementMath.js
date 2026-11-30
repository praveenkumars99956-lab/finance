import { supabase as defaultSupabase } from './supabase'
import { filterAssignedFinance } from './agentAssignments'

const EMPTY_TOTALS = {
  assignedAmount: 0,
  totalCollected: 0,
  previouslySettled: 0,
  availableForSettlement: 0
}

function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
}

function isMissingRpc(error) {
  if (!error) return false
  if (error.code === 'PGRST202') return true

  return /does not exist|could not find the function/i.test(
    String(error.message || '')
  )
}

function fromRpc(data) {
  if (!data) return null

  return {
    assignedAmount: roundMoney(data.assigned_amount),
    totalCollected: roundMoney(data.total_collected),
    previouslySettled: roundMoney(data.previously_settled),
    availableForSettlement: roundMoney(
      data.available_for_settlement
    ),
    source: 'rpc'
  }
}

/** Pure fallback for projects where the settlement RPC has not been deployed. */
export function calculateSettlementTotals({
  agentId,
  financeRecords,
  assignments,
  payments,
  settlements
}) {
  const filteredRecords = filterAssignedFinance(
    financeRecords,
    assignments
  )
  const financeIds = new Set(
    filteredRecords.map((record) => String(record.id))
  )

  const assignedAmount = filteredRecords.reduce(
    (total, record) => total + Number(record.amount || 0),
    0
  )

  const totalCollected = (payments || [])
    .filter((payment) =>
      financeIds.has(String(payment.finance_record_id))
    )
    .reduce(
      (total, payment) =>
        total + Number(payment.payment_amount || 0),
      0
    )

  const previouslySettled = (settlements || [])
    .filter((settlement) => {
      const sameAgent =
        String(settlement.agent_id) === String(agentId)
      const countedStatus =
        settlement.status === 'settled' ||
        settlement.status === 'partial'

      return sameAgent && countedStatus
    })
    .reduce(
      (total, settlement) =>
        total + Number(settlement.total_collected || 0),
      0
    )

  return {
    assignedAmount: roundMoney(assignedAmount),
    totalCollected: roundMoney(totalCollected),
    previouslySettled: roundMoney(previouslySettled),
    availableForSettlement: roundMoney(
      Math.max(totalCollected - previouslySettled, 0)
    )
  }
}

/** Prefer the database totals; fall back only when the RPC is unavailable. */
export async function loadAgentSettlementTotals(agentId, client = defaultSupabase) {
  const numericAgentId = Number(agentId)

  if (!Number.isFinite(numericAgentId)) {
    return { ...EMPTY_TOTALS, source: 'client' }
  }

  const rpcResult = await client.rpc(
    'finance_agent_settlement_totals',
    { p_agent_id: numericAgentId }
  )

  if (!rpcResult.error) {
    return (
      fromRpc(rpcResult.data) || {
        ...EMPTY_TOTALS,
        source: 'rpc'
      }
    )
  }

  if (!isMissingRpc(rpcResult.error)) {
    throw rpcResult.error
  }

  const [
    assignmentResult,
    settlementResult
  ] = await Promise.all([
    client
      .from('category_agent_assignments')
      .select('category_id, collection_type')
      .eq('agent_id', numericAgentId)
      .eq('status', 'active'),
    client
      .from('agent_settlements')
      .select('agent_id, total_collected, status')
      .eq('agent_id', numericAgentId)
  ])

  if (assignmentResult.error) throw assignmentResult.error
  if (settlementResult.error) throw settlementResult.error

  const assignments = assignmentResult.data || []
  const categoryIds = [...new Set(
    assignments
      .map((assignment) => assignment.category_id)
      .filter(Boolean)
  )]

  let financeRecords = []
  let payments = []

  if (categoryIds.length > 0) {
    const financeResult = await client
      .from('finance_records')
      .select(`
        id,
        amount,
        finance_type,
        collection_category_id
      `)
      .in('collection_category_id', categoryIds)

    if (financeResult.error) throw financeResult.error

    financeRecords = financeResult.data || []
    const financeIds = financeRecords.map((record) => record.id)

    if (financeIds.length > 0) {
      const paymentResult = await client
        .from('finance_payments')
        .select('finance_record_id, payment_amount')
        .in('finance_record_id', financeIds)

      if (paymentResult.error) throw paymentResult.error
      payments = paymentResult.data || []
    }
  }

  return {
    ...calculateSettlementTotals({
      agentId: numericAgentId,
      financeRecords,
      assignments,
      payments,
      settlements: settlementResult.data || []
    }),
    source: 'client'
  }
}

function getPreviewStatus(available, covered) {
  if (available > 0 && Math.abs(available - covered) < 0.01) {
    return 'settled'
  }

  if (covered > 0) {
    return 'partial'
  }

  return 'pending'
}

/** Save through the server RPC; keep the old insert only as a compatibility path. */
export async function saveAgentSettlement({
  agentId,
  settlementDate,
  remittedAmount,
  returnedAmount,
  notes,
  assignedAmount,
  availableForSettlement,
  userId,
  client = defaultSupabase
}) {
  const remitted = roundMoney(remittedAmount)
  const returned = roundMoney(returnedAmount)

  const rpcResult = await client.rpc(
    'finance_create_agent_settlement',
    {
      p_agent_id: Number(agentId),
      p_settlement_date: settlementDate,
      p_remitted_amount: remitted,
      p_returned_amount: returned,
      p_notes: notes?.trim() || null
    }
  )

  if (!rpcResult.error || !isMissingRpc(rpcResult.error)) {
    return {
      data: rpcResult.data,
      error: rpcResult.error || null,
      source: 'rpc'
    }
  }

  const covered = roundMoney(remitted + returned)
  const available = roundMoney(availableForSettlement)
  const variance = roundMoney(available - covered)

  const insertResult = await client
    .from('agent_settlements')
    .insert({
      agent_id: Number(agentId),
      settlement_date: settlementDate,
      assigned_amount: roundMoney(assignedAmount),
      total_collected: covered,
      remitted_amount: remitted,
      returned_amount: returned,
      variance,
      status: getPreviewStatus(available, covered),
      notes: notes?.trim() || null,
      created_by: userId
    })

  return {
    data: insertResult.data,
    error: insertResult.error || null,
    source: 'client'
  }
}
