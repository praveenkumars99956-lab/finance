import { Fragment, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { isAutoFinanceEnabled } from '../../services/autoFinance'
import { getAgentRecord, listAssignedRecoveryCases } from '../../services/agentAutoFinance'
import AgentRecoveryCaseDetail from '../../components/agentAutoFinance/AgentRecoveryCaseDetail'
import { notify } from '../../utils/notify'
import { getLocale } from '../../utils/money'

function AgentAutoFinance() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()

  const [agent, setAgent] = useState(null)
  const [cases, setCases] = useState([])
  const [loading, setLoading] = useState(true)
  const [flagEnabled, setFlagEnabled] = useState(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [expanded, setExpanded] = useState({})

  useEffect(() => {
    loadAutoFinance()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadAutoFinance() {
    setLoading(true)

    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()

      if (sessionError || !sessionData?.session?.user) {
        notify(t('pleaseLoginAgain'))
        navigate('/')
        return
      }

      const loggedInUser = sessionData.session.user

      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', loggedInUser.id)
        .single()

      if (profileError) {
        notify(t('unableVerifyAgentLogin'))
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/')
        return
      }

      const role = String(profileData?.role || '').trim().toLowerCase()

      if (role !== 'agent') {
        if (role === 'admin') {
          navigate('/admin')
        } else {
          await supabase.auth.signOut({ scope: 'local' })
          navigate('/')
        }
        return
      }

      const flag = await isAutoFinanceEnabled()
      setFlagEnabled(Boolean(flag.enabled))

      if (!flag.enabled) {
        return
      }

      const { data: agentData, error: agentError } = await getAgentRecord(loggedInUser.id)

      if (agentError) {
        notify(t('unableLoadAgentAccount'))
        return
      }

      if (!agentData) {
        notify(t('agentAccountNotFound'))
        return
      }

      if (String(agentData.status || '').trim().toLowerCase() !== 'active') {
        notify(t('agentAccountInactive'))
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/')
        return
      }

      setAgent(agentData)

      const result = await listAssignedRecoveryCases({ agentId: agentData.id })

      if (result.error) {
        notify(t('unableLoadAutoFinanceCases', { message: result.error.message }))
        return
      }

      setCases(result.data)
    } catch (error) {
      console.error('[agent-auto-finance] failed to load assigned cases', error)
      notify(
        t('unableLoadAutoFinanceCases', {
          message: error?.message || t('agentAutoFinanceUnavailable')
        })
      )
    } finally {
      setLoading(false)
    }
  }

  const formatDate = (value) => {
    if (!value) return '-'
    const datePart = String(value).split('T')[0]
    const date = new Date(`${datePart}T00:00:00`)
    if (Number.isNaN(date.getTime())) return '-'
    return date.toLocaleDateString(getLocale(i18n.resolvedLanguage))
  }

  const statusLabel = (status) => {
    const value = String(status || '').trim()
    if (!value) return '-'
    return t(value, { defaultValue: value })
  }

  const filteredCases = useMemo(() => {
    const term = search.trim().toLowerCase()

    return cases.filter((caseRow) => {
      if (statusFilter !== 'all' && caseRow.status !== statusFilter) return false
      if (!term) return true

      const vehicle = caseRow.auto_vehicles || {}
      return [
        caseRow.id,
        caseRow.status,
        caseRow.reason,
        caseRow.outcome_notes,
        vehicle.registration_number,
        vehicle.registration_state,
        vehicle.vin,
        vehicle.make,
        vehicle.model,
        vehicle.manufacture_year
      ].some((value) => String(value ?? '').toLowerCase().includes(term))
    })
  }, [cases, search, statusFilter])

  const statusOptions = useMemo(() => {
    const values = cases.map((caseRow) => caseRow.status).filter(Boolean)
    return ['all', ...new Set(values)]
  }, [cases])

  const openCount = cases.filter((caseRow) => caseRow.status === 'open').length
  const closedCount = cases.filter((caseRow) =>
    ['closed', 'recovered', 'settled'].includes(String(caseRow.status || ''))
  ).length

  if (loading || flagEnabled === null) {
    return (
      <div className="customer-profile-page">
        <div style={{ padding: 40, textAlign: 'center' }}>
          <h2>{t('appName')}</h2>
          <p>{t('loading')}</p>
        </div>
      </div>
    )
  }

  if (!flagEnabled) {
    return (
      <div className="customer-profile-page">
        <div className="daily-manage-section" style={{ padding: 24, textAlign: 'center' }}>
          <h2 style={{ marginTop: 0 }}>{t('autoFinance')}</h2>
          <p style={{ color: 'var(--fs-agent-muted, #6b5c86)' }}>
            {t('agentAutoFinanceDisabledHint')}
          </p>
          <button type="button" className="back-button" onClick={() => navigate('/agent')}>
            {t('agentDashboard')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="customer-profile-page">
      <div className="customer-profile-header">
        <div>
          <p>{t('appName')}</p>
          <h1>{t('autoFinance')}</h1>
          <span>{t('assignedRecoveryCasesHint')}</span>
        </div>
        <button type="button" className="back-button" onClick={() => navigate('/agent')}>
          ← {t('agentDashboard')}
        </button>
      </div>

      <div className="daily-manage-section">
        <div className="daily-info-grid">
          <div>
            <span>{t('agent')}</span>
            <strong>{agent?.full_name || '-'}</strong>
          </div>
          <div>
            <span>{t('agentIdLabel')}</span>
            <strong>{agent?.agent_id || '-'}</strong>
          </div>
          <div>
            <span>{t('status')}</span>
            <strong>{statusLabel(agent?.status)}</strong>
          </div>
        </div>
      </div>

      <div className="daily-manage-summary">
        <div>
          <span>{t('assignedRecoveryCases')}</span>
          <strong>{cases.length}</strong>
        </div>
        <div>
          <span>{t('open', { defaultValue: 'Open' })}</span>
          <strong>{openCount}</strong>
        </div>
        <div>
          <span>{t('closed', { defaultValue: 'Closed' })}</span>
          <strong>{closedCount}</strong>
        </div>
      </div>

      <div className="daily-manage-section">
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('searchRecoveryCases')}
            style={{ flex: '1 1 220px', minWidth: 180 }}
          />
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            aria-label={t('allStatuses')}
          >
            {statusOptions.map((status) => (
              <option key={status} value={status}>
                {status === 'all' ? t('allStatuses') : statusLabel(status)}
              </option>
            ))}
          </select>
          <span
            style={{
              fontSize: 12,
              color: 'var(--fs-agent-muted, #6b5c86)',
              border: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))',
              borderRadius: 999,
              padding: '4px 10px'
            }}
          >
            {t('viewOnly')}
          </span>
        </div>
      </div>

      <div className="daily-manage-section">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{t('assignedRecoveryCases')}</h3>
          <span style={{ fontSize: 12, color: 'var(--fs-agent-muted, #6b5c86)' }}>
            {filteredCases.length}/{cases.length}
          </span>
        </div>

        {filteredCases.length === 0 ? (
          <p style={{ color: 'var(--fs-agent-muted, #6b5c86)' }}>{t('noAssignedRecoveryCases')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 760 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))' }}>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }}>{t('caseId')}</th>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }}>{t('vehicle')}</th>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }}>{t('vin')}</th>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }}>{t('status')}</th>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }}>{t('openedOn')}</th>
                  <th style={{ textAlign: 'left', padding: '8px 6px' }} />
                </tr>
              </thead>
              <tbody>
                {filteredCases.map((caseRow) => {
                  const vehicle = caseRow.auto_vehicles || {}
                  const detailOpen = Boolean(expanded[caseRow.id])
                  const vehicleTitle = [
                    vehicle.registration_number,
                    vehicle.make,
                    vehicle.model,
                    vehicle.manufacture_year
                  ].filter(Boolean).join(' · ')

                  return (
                    <Fragment key={caseRow.id}>
                      <tr style={{ borderBottom: '1px solid var(--fs-agent-border, rgba(53,16,120,0.08))' }}>
                        <td style={{ padding: '10px 6px', fontWeight: 700 }}>#{caseRow.id}</td>
                        <td style={{ padding: '10px 6px' }}>{vehicleTitle || '-'}</td>
                        <td style={{ padding: '10px 6px', wordBreak: 'break-word' }}>{vehicle.vin || '-'}</td>
                        <td style={{ padding: '10px 6px' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              fontSize: 11,
                              fontWeight: 700,
                              color: 'var(--fs-agent-link-active, #351078)',
                              background: 'var(--fs-agent-link-active-bg, rgba(53,16,120,0.1))',
                              borderRadius: 999,
                              padding: '3px 8px'
                            }}
                          >
                            {statusLabel(caseRow.status)}
                          </span>
                        </td>
                        <td style={{ padding: '10px 6px' }}>{formatDate(caseRow.opened_at)}</td>
                        <td style={{ padding: '10px 6px', textAlign: 'right' }}>
                          <button
                            type="button"
                            className="back-button"
                            onClick={() =>
                              setExpanded((current) => ({
                                ...current,
                                [caseRow.id]: !current[caseRow.id]
                              }))
                            }
                          >
                            {detailOpen ? t('hide', 'Hide') : t('details', 'Details')}
                          </button>
                        </td>
                      </tr>
                      {detailOpen && (
                        <tr style={{ borderBottom: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))' }}>
                          <td colSpan={6} style={{ padding: '10px 6px 14px' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('reason')}
                                </span>
                                <strong>{caseRow.reason || '-'}</strong>
                              </div>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('outcomeNotes')}
                                </span>
                                <strong>{caseRow.outcome_notes || '-'}</strong>
                              </div>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('vehicle')}
                                </span>
                                <strong>
                                  {vehicle.registration_number || '-'}
                                  {vehicle.registration_state ? ` · ${vehicle.registration_state}` : ''}
                                </strong>
                              </div>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('vin')}
                                </span>
                                <strong>{vehicle.vin || '-'}</strong>
                              </div>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('linkedFinance')}
                                </span>
                                <strong>{caseRow.finance_record_id ? `#${caseRow.finance_record_id}` : '-'}</strong>
                              </div>
                              <div>
                                <span style={{ display: 'block', fontSize: 11, color: 'var(--fs-agent-muted, #6b5c86)' }}>
                                  {t('closedOn')}
                                </span>
                                <strong>{formatDate(caseRow.closed_at)}</strong>
                              </div>
                            </div>
                            <AgentRecoveryCaseDetail
                              caseRow={caseRow}
                              agentId={agent?.id}
                              onChanged={loadAutoFinance}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

export default AgentAutoFinance
