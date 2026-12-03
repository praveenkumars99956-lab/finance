import { formatMoney as formatMoneyValue } from '../../utils/money'
import { notify } from '../../utils/notify'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { deleteAgentSettlement } from '../../services/agentSettlementDelete'
import { loadAgentSettlementTotals, saveAgentSettlement } from '../../services/agentSettlementMath'
import SelectMenu from '../../components/SelectMenu'

function AgentSettlement() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()

  const [agents, setAgents] = useState([])
  const [settlements, setSettlements] = useState([])

  const [selectedAgent, setSelectedAgent] = useState('')

  const [settlementDate, setSettlementDate] = useState(
    new Date().toISOString().split('T')[0]
  )

  const [assignedAmount, setAssignedAmount] = useState(0)
  const [totalCollected, setTotalCollected] = useState(0)
  const [previouslySettled, setPreviouslySettled] = useState(0)

  const [remittedAmount, setRemittedAmount] = useState('')
  const [returnedAmount, setReturnedAmount] = useState('')
  const [notes, setNotes] = useState('')

  const [loading, setLoading] = useState(true)
  const [agentLoading, setAgentLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    loadPage()
  }, [])

  // =========================================
  // LOAD PAGE
  // =========================================

  async function loadPage() {
    setLoading(true)

    const {
      data: sessionData,
      error: sessionError
    } = await supabase.auth.getSession()

    if (
      sessionError ||
      !sessionData?.session
    ) {
      notify(
        t('agentLoginSessionEnded')
      )

      navigate('/')
      return
    }

    await Promise.all([
      loadAgents(),
      loadSettlements()
    ])

    setLoading(false)
  }

  // =========================================
  // LOAD AGENTS
  // =========================================

  const loadAgents = async () => {
    const {
      data,
      error
    } = await supabase
      .from('agents')
      .select('*')
      .eq('status', 'active')
      .order('full_name')

    if (error) {
      console.error(
        'AGENT ERROR:',
        error
      )

      notify(
        t('agentsLoadFailed', { message: error.message })
      )

      return
    }

    setAgents(data || [])
  }

  // =========================================
  // LOAD SETTLEMENT HISTORY
  // =========================================

  const loadSettlements = async () => {
    const {
      data,
      error
    } = await supabase
      .from('agent_settlements')
      .select(`
        *,
        agents (
          id,
          agent_id,
          full_name
        )
      `)
      .order(
        'settlement_date',
        {
          ascending: false
        }
      )
      .order(
        'created_at',
        {
          ascending: false
        }
      )

    if (error) {
      console.error(
        'SETTLEMENT ERROR:',
        error
      )

      notify(
        t('settlementsLoadFailed', { message: error.message })
      )

      return
    }

    setSettlements(data || [])
  }

  // =========================================
  // FORMAT MONEY
  // =========================================

  const formatMoney = (value) => formatMoneyValue(value, i18n.resolvedLanguage)

  // =========================================
  // FORMAT DATE
  // =========================================

  const formatDate = (value) => {
    if (!value) {
      return '-'
    }

    return new Date(
      `${value}T00:00:00`
    ).toLocaleDateString(
      { en: 'en-IN', ta: 'ta-IN', hi: 'hi-IN', ml: 'ml-IN' }[i18n.resolvedLanguage] || 'en-IN'
    )
  }

  // =========================================
  // RESET AGENT TOTALS
  // =========================================

  const resetAgentTotals = () => {
    setAssignedAmount(0)
    setTotalCollected(0)
    setPreviouslySettled(0)
    setRemittedAmount('')
    setReturnedAmount('')
  }

  // =========================================
  // LOAD SELECTED AGENT TOTALS
  // =========================================

  const loadAgentTotals = async (agentId) => {
    if (!agentId) {
      resetAgentTotals()
      return
    }

    setAgentLoading(true)

    try {
      const totals = await loadAgentSettlementTotals(agentId)

      setAssignedAmount(totals.assignedAmount)
      setTotalCollected(totals.totalCollected)
      setPreviouslySettled(totals.previouslySettled)
    } catch (error) {
      console.error(
        'AGENT TOTAL ERROR:',
        error
      )

      resetAgentTotals()

      notify(
        t('agentSettlementTotalsFailed', { message: error.message })
      )
    }

    setAgentLoading(false)
  }

  // =========================================
  // AGENT CHANGE
  // =========================================

  const handleAgentChange = async (value) => {
    setSelectedAgent(
      value
    )

    setRemittedAmount('')
    setReturnedAmount('')
    setNotes('')

    await loadAgentTotals(
      value
    )
  }

  // =========================================
  // AVAILABLE FOR SETTLEMENT
  // =========================================

  const availableForSettlement =
    useMemo(() => {
      const value =
        Number(totalCollected || 0) -
        Number(previouslySettled || 0)

      return Math.max(
        value,
        0
      )
    }, [
      totalCollected,
      previouslySettled
    ])

  // =========================================
  // VARIANCE
  // =========================================

  const variance =
    useMemo(() => {
      const remitted =
        Number(
          remittedAmount || 0
        )

      const returned =
        Number(
          returnedAmount || 0
        )

      return (
        availableForSettlement -
        remitted -
        returned
      )
    }, [
      availableForSettlement,
      remittedAmount,
      returnedAmount
    ])

  // =========================================
  // STATUS
  // =========================================

  const getSettlementStatus = () => {
    const remitted =
      Number(
        remittedAmount || 0
      )

    const returned =
      Number(
        returnedAmount || 0
      )

    if (
      availableForSettlement > 0 &&
      Math.abs(variance) < 0.01
    ) {
      return 'settled'
    }

    if (
      remitted > 0 ||
      returned > 0
    ) {
      return 'partial'
    }

    return 'pending'
  }

  // =========================================
  // SAVE SETTLEMENT
  // =========================================

  const saveSettlement = async (e) => {
    e.preventDefault()

    if (!selectedAgent) {
      notify(
        t('selectAgent')
      )
      return
    }

    if (!settlementDate) {
      notify(
        t('selectSettlementDate')
      )
      return
    }

    if (
      availableForSettlement <= 0
    ) {
      notify(
        t('noAvailableCollectionToSettle')
      )
      return
    }

    const remitted =
      Number(
        remittedAmount || 0
      )

    const returned =
      Number(
        returnedAmount || 0
      )

    if (
      remitted < 0 ||
      returned < 0
    ) {
      notify(
        t('settlementAmountsCannotBeNegative')
      )
      return
    }

    if (
      remitted === 0 &&
      returned === 0
    ) {
      notify(
        t('enterRemittedOrReturnedAmount')
      )
      return
    }

    if (
      remitted + returned >
      availableForSettlement
    ) {
      notify(
        t('settlementExceedsAvailable', {
          amount: formatMoney(availableForSettlement)
        })
      )
      return
    }

    const {
      data: sessionData,
      error: sessionError
    } =
      await supabase.auth.getSession()

    if (
      sessionError ||
      !sessionData?.session?.user
    ) {
      notify(
        t('agentLoginSessionEnded')
      )

      navigate('/')
      return
    }

    const userId =
      sessionData.session.user.id

    const settlementCoveredAmount =
      remitted + returned

    const confirmSave =
      window.confirm(
        t('confirmSaveSettlement', {
          amount: formatMoney(settlementCoveredAmount)
        })
      )

    if (!confirmSave) {
      return
    }

    setSaving(true)

    const {
      error
    } = await saveAgentSettlement({
      agentId: selectedAgent,
      settlementDate,
      remittedAmount: remitted,
      returnedAmount: returned,
      notes,
      assignedAmount,
      availableForSettlement,
      userId
    })

    if (error) {
      console.error(
        'SAVE SETTLEMENT ERROR:',
        error
      )

      notify(
        t('settlementSaveFailed', { message: error.message })
      )

      setSaving(false)
      return
    }

    notify(
      t('agentSettlementSavedSuccessfully')
    )

    setRemittedAmount('')
    setReturnedAmount('')
    setNotes('')

    await Promise.all([
      loadSettlements(),
      loadAgentTotals(
        selectedAgent
      )
    ])

    setSaving(false)
  }

  // =========================================
  // DELETE SETTLEMENT
  // =========================================

  const deleteSettlement = async (settlement) => {
    await deleteAgentSettlement({
      settlement,
      t,
      notify,
      onDeleted: async () => {
        await Promise.all([
          loadSettlements(),
          selectedAgent
            ? loadAgentTotals(selectedAgent)
            : Promise.resolve()
        ])
      }
    })
  }

  // =========================================
  // LOADING
  // =========================================

  if (loading) {
    return (
      <div className="customer-profile-page">

        <p>
          {t('loadingAgentSettlement')}
        </p>

      </div>
    )
  }

  return (
    <div className="customer-profile-page">

      {/* HEADER */}

      <div className="customer-profile-header">

        <div>

          <p>
            {t('appName')}
          </p>

          <h1>
            {t('agentSettlement')}
          </h1>

          <span>
            {t('agentSettlementDescription')}
          </span>

        </div>

        <button
          className="back-button"
          onClick={() =>
            navigate('/admin')
          }
        >
          ← {t('adminDashboard')}
        </button>

      </div>

      {/* NEW SETTLEMENT */}

      <div className="daily-manage-section">

        <h2>
          {t('newSettlement')}
        </h2>

        <form
          onSubmit={
            saveSettlement
          }
        >

          <div className="daily-info-grid">

            {/* AGENT */}

            <div>

              <label>
                {t('agent')} *
              </label>

              <SelectMenu
                value={selectedAgent}
                onChange={handleAgentChange}
                ariaLabel={t('agent')}
                placeholder={t('selectAgent')}
                options={agents.map((agent) => ({
                  value: String(agent.id),
                  label: `${agent.full_name} - ${agent.agent_id}`
                }))}
              />

            </div>

            {/* DATE */}

            <div>

              <label htmlFor="settlement-date">
                {t('settlementDate')} *
              </label>

              <input
                id="settlement-date"
                type="date"
                value={
                  settlementDate
                }
                onChange={(e) =>
                  setSettlementDate(
                    e.target.value
                  )
                }
                required
              />

            </div>

          </div>

          {/* AGENT TOTALS */}

          {selectedAgent && (

            <div
              style={{
                marginTop: '22px'
              }}
            >

              <h3>
                {t('agentCollectionSummary')}
              </h3>

              {agentLoading ? (

                <p>
                  {t('calculatingAgentCollections')}
                </p>

              ) : (

                <div className="daily-manage-summary">

                  <div>

                    <span>
                      {t('assignedAmount')}
                    </span>

                    <strong>
                      ₹{formatMoney(
                        assignedAmount
                      )}
                    </strong>

                  </div>

                  <div>

                    <span>
                      {t('totalActualCollected')}
                    </span>

                    <strong>
                      ₹{formatMoney(
                        totalCollected
                      )}
                    </strong>

                  </div>

                  <div>

                    <span>
                      {t('previouslySettled')}
                    </span>

                    <strong>
                      ₹{formatMoney(
                        previouslySettled
                      )}
                    </strong>

                  </div>

                  <div>

                    <span>
                      {t('availableForSettlement')}
                    </span>

                    <strong>
                      ₹{formatMoney(
                        availableForSettlement
                      )}
                    </strong>

                  </div>

                </div>

              )}

            </div>

          )}

          {/* REMITTANCE */}

          {selectedAgent &&
            !agentLoading &&
            availableForSettlement > 0 && (

            <div
              style={{
                marginTop: '24px'
              }}
            >

              <h3>
                {t('settlementEntry')}
              </h3>

              <div className="daily-info-grid">

                <div>

                  <label>
                    {t('remittedAmount')}
                  </label>

                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    max={
                      availableForSettlement
                    }
                    placeholder="0.00"
                    value={
                      remittedAmount
                    }
                    onChange={(e) =>
                      setRemittedAmount(
                        e.target.value
                      )
                    }
                  />

                </div>

                <div>

                  <label>
                    {t('returnedAmount')}
                  </label>

                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    max={
                      availableForSettlement
                    }
                    placeholder="0.00"
                    value={
                      returnedAmount
                    }
                    onChange={(e) =>
                      setReturnedAmount(
                        e.target.value
                      )
                    }
                  />

                </div>

              </div>

              {/* SUMMARY */}

              <div
                style={{
                  marginTop: '22px',
                  padding: '18px',
                  borderRadius: '12px',
                  background: 'var(--fs-inline-soft, #f8fafc)'
                }}
              >

                <h3>
                  {t('settlementSummary')}
                </h3>

                <p>
                  {t('available')}:
                  {' '}
                  <strong>
                    ₹{formatMoney(
                      availableForSettlement
                    )}
                  </strong>
                </p>

                <p>
                  {t('remitted')}:
                  {' '}
                  <strong>
                    ₹{formatMoney(
                      remittedAmount
                    )}
                  </strong>
                </p>

                <p>
                  {t('returned')}:
                  {' '}
                  <strong>
                    ₹{formatMoney(
                      returnedAmount
                    )}
                  </strong>
                </p>

                <p>
                  {t('remainingVariance')}:
                  {' '}
                  <strong>
                    ₹{formatMoney(
                      variance
                    )}
                  </strong>
                </p>

                <p>
                  {t('status')}:
                  {' '}
                  <strong>
                    {t(getSettlementStatus())}
                  </strong>
                </p>

              </div>

              {/* NOTES */}

              <div
                style={{
                  marginTop: '18px'
                }}
              >

                <label>
                  {t('notes')}
                </label>

                <textarea
                  rows="3"
                  placeholder={t('optionalSettlementNotes')}
                  value={notes}
                  onChange={(e) =>
                    setNotes(
                      e.target.value
                    )
                  }
                  style={{
                    width: '100%',
                    marginTop: '8px'
                  }}
                />

              </div>

              <button
                type="submit"
                className="record-payment-button"
                disabled={
                  saving ||
                  agentLoading
                }
                style={{
                  marginTop: '18px'
                }}
              >
                {
                  saving
                    ? t('saving')
                    : t('saveSettlement')
                }
              </button>

            </div>

          )}

          {/* NOTHING TO SETTLE */}

          {selectedAgent &&
            !agentLoading &&
            availableForSettlement <= 0 && (

            <div
              style={{
                marginTop: '22px',
                padding: '16px',
                background: 'var(--fs-inline-soft, #eaf8ef)',
                borderRadius: '10px'
              }}
            >

              <strong>
                ✅ {t('noPendingSettlementForAgent')}
              </strong>

            </div>

          )}

        </form>

      </div>

      {/* SETTLEMENT HISTORY */}

      <div className="daily-manage-section">

        <h2>
          {t('settlementHistory')}
        </h2>

        {settlements.length === 0 ? (

          <div className="no-payment-history">

            {t('noSettlementHistoryFound')}

          </div>

        ) : (

          <div
            style={{
              overflowX: 'auto'
            }}
          >

            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse'
              }}
            >

              <thead>

                <tr>

                  <th style={thStyle}>
                    {t('date')}
                  </th>

                  <th style={thStyle}>
                    {t('agent')}
                  </th>

                  <th style={thStyle}>
                    {t('settledAmount')}
                  </th>

                  <th style={thStyle}>
                    {t('remitted')}
                  </th>

                  <th style={thStyle}>
                    {t('returned')}
                  </th>

                  <th style={thStyle}>
                    {t('remainingVariance')}
                  </th>

                  <th style={thStyle}>
                    {t('status')}
                  </th>

                  <th style={thStyle}>
                    {t('actions')}
                  </th>

                </tr>

              </thead>

              <tbody>

                {settlements.map(
                  (settlement) => (

                    <tr
                      key={
                        settlement.id
                      }
                      style={{
                        borderTop:
                          '1px solid #e5e7eb'
                      }}
                    >

                      <td style={tdStyle}>

                        {formatDate(
                          settlement
                            .settlement_date
                        )}

                      </td>

                      <td style={tdStyle}>

                        {
                          settlement
                            .agents
                            ?.full_name ||
                          '-'
                        }

                      </td>

                      <td style={tdStyle}>

                        ₹{formatMoney(
                          settlement
                            .total_collected
                        )}

                      </td>

                      <td style={tdStyle}>

                        ₹{formatMoney(
                          settlement
                            .remitted_amount
                        )}

                      </td>

                      <td style={tdStyle}>

                        ₹{formatMoney(
                          settlement
                            .returned_amount
                        )}

                      </td>

                      <td style={tdStyle}>

                        ₹{formatMoney(
                          settlement
                            .variance
                        )}

                      </td>

                      <td style={tdStyle}>

                        {
                          t(settlement.status)
                        }

                      </td>

                      <td style={tdStyle}>

                        <button
                          type="button"
                          className="record-payment-button table-delete-button"
                          onClick={() =>
                            deleteSettlement(
                              settlement
                            )
                          }
                        >
                          {t('delete')}
                        </button>

                      </td>

                    </tr>

                  )
                )}

              </tbody>

            </table>

          </div>

        )}

      </div>

    </div>
  )
}

const thStyle = {
  textAlign: 'left',
  padding: '12px'
}

const tdStyle = {
  padding: '12px'
}

export default AgentSettlement