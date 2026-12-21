import { formatMoney as formatMoneyValue, getLocale } from '../../utils/money'
import { getLocalDateString as getLocalDate } from '../../utils/localDate'
import {
  getCollectedAmount,
  getInstallmentAmount,
  getPeriodCount
} from '../../utils/loanSummary'
import { notify } from '../../utils/notify'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { normalizeFinanceType } from '../../services/agentAssignments'
import { loadAccessContext } from '../../services/access'
import { EvidenceHistory } from '../../components/CollectionEvidence'
import CalendarDatePicker from '../../components/CalendarDatePicker'
import {
  getBalanceForDate,
  getPaymentLimitForDate
} from '../../services/loanBalances'

function getMinimumPaymentDate(finance) {
  const entryDate = String(
    finance?.entry_date || finance?.payment_date || ''
  ).slice(0, 10)
  if (normalizeFinanceType(finance?.finance_type) === 'interest_only') {
    return entryDate
  }

  return entryDate && entryDate <= getLocalDate() ? entryDate : ''
}

function getValidPaymentDate(date, finance) {
  const minimumDate = getMinimumPaymentDate(finance)
  const maximumDate = getLocalDate()

  if (minimumDate && minimumDate > maximumDate) return ''
  if (!date || date > maximumDate) return maximumDate
  if (minimumDate && date < minimumDate) return minimumDate
  return date
}

function AgentCollection() {
  const navigate = useNavigate()
  const { financeId } = useParams()
  const { t, i18n } = useTranslation()

  const [finance, setFinance] = useState(null)
  const [payments, setPayments] = useState([])
  const [adjustments, setAdjustments] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [currentAgent, setCurrentAgent] = useState(null)
  const loadVersion = useRef(0)
  const savingRef = useRef(false)
  const routeRef = useRef(financeId)
  routeRef.current = financeId

  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(getLocalDate)
  const minimumPaymentDate = getMinimumPaymentDate(finance)
  const collectionDateUnavailable =
    Boolean(minimumPaymentDate && minimumPaymentDate > getLocalDate())

  // =========================================
  // INITIAL LOAD
  // =========================================

  useEffect(() => {
    loadCollection()
    return () => { loadVersion.current += 1 }
  }, [financeId])

  useEffect(() => {
    if (!finance) return

    const validDate = getValidPaymentDate(paymentDate, finance)

    if (validDate !== paymentDate) setPaymentDate(validDate)
  }, [
    finance?.entry_date,
    finance?.finance_type,
    finance?.payment_date,
    paymentDate
  ])

  // =========================================
  // LOAD COLLECTION
  // =========================================

  // Resolve identity and assignment afresh for both page loading and submission.
  // Database RLS and payment RPCs must enforce the same authorization rules.
  const verifyCollectionAccess = async (recordId) => {
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData?.user) {
      throw new Error(t('agentLoginSessionEnded'))
    }
    const user = userData.user
    const { access, error: accessError } = await loadAccessContext()
    if (accessError || access?.role !== 'agent') {
      throw new Error(t('unableVerifyAgentLogin'))
    }
    const { data: agent, error: agentError } = await supabase
      .from('agents')
      .select('id, agent_id, full_name, status, auth_user_id')
      .eq('auth_user_id', user.id)
      .single()
    if (agentError || !agent?.id ||
        String(agent.status || '').trim().toLowerCase() !== 'active') {
      throw new Error(!agent?.id
        ? t('agentAccountNotFound')
        : t('agentAccountInactive'))
    }
    const { data: record, error: financeError } = await supabase
      .from('finance_records')
      .select(`
        *,
        customers (id, customer_id, full_name, phone, address, status),
        collection_categories (id, category_name)
      `)
      .eq('id', recordId)
      .single()
    if (financeError || !record || record.collection_category_id == null) {
      throw new Error(t('collectionFinanceUnavailable'))
    }
    const { data: assignments, error: assignmentError } = await supabase
      .from('category_agent_assignments')
      .select('id, collection_type')
      .eq('agent_id', agent.id)
      .eq('category_id', record.collection_category_id)
      .eq('status', 'active')
      .limit(100)
    const hasTypeAssignment = (assignments || []).some((assignment) => {
      const assignedType = normalizeFinanceType(assignment.collection_type)
      return !assignedType ||
        assignedType === 'all' ||
        assignedType === normalizeFinanceType(record.finance_type)
    })
    if (assignmentError || !hasTypeAssignment) {
      throw new Error(t('collectionAssignmentInactive'))
    }

    // Interest-only balances are date-aware and ledger-derived. Read the same
    // tables used by the admin screen before showing or validating a limit.
    const [{ data: paymentData, error: paymentError }, { data: adjustmentData, error: adjustmentError }] = await Promise.all([
      supabase
        .from('finance_payments')
        .select('*')
        .eq('finance_record_id', recordId)
        .order('payment_date', { ascending: false })
        .order('created_at', { ascending: false }),
      supabase
        .from('finance_principal_adjustments')
        .select('*')
        .eq('finance_record_id', recordId)
        .order('adjustment_date', { ascending: false })
        .order('created_at', { ascending: false })
    ])
    if (paymentError) throw paymentError
    // Agents do not have RLS access to principal adjustments. Treat a denied
    // read as "no adjustments" rather than blocking collections.
    if (adjustmentError) {
      console.error('Principal adjustment load error:', adjustmentError)
    }

    return {
      user,
      agent,
      record,
      payments: paymentData || [],
      adjustments: adjustmentError ? [] : (adjustmentData || [])
    }
  }

  const denyCollectionAccess = (error) => {
    setFinance(null)
    setPayments([])
    setAdjustments([])
    setCurrentAgent(null)
    console.error('COLLECTION ACCESS ERROR:', error)
    notify(error?.message || t('unableVerifyCollectionAccess'))
    navigate('/agent', { replace: true })
  }

  async function loadCollection() {
    const version = ++loadVersion.current
    setLoading(true)
    setFinance(null)
    setPayments([])
    setAdjustments([])
    setCurrentAgent(null)
    try {
      const { agent, record, payments: paymentData, adjustments: adjustmentData } =
        await verifyCollectionAccess(financeId)
      if (version !== loadVersion.current) return

      setCurrentAgent(agent)
      setFinance(record)
      setPayments(paymentData)
      setAdjustments(adjustmentData)
    } catch (error) {
      if (version === loadVersion.current) denyCollectionAccess(error)
    } finally {
      if (version === loadVersion.current) setLoading(false)
    }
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

    const date = new Date(
      `${value}T00:00:00`
    )

    return date.toLocaleDateString(
      getLocale(i18n.resolvedLanguage)
    )
  }

  // =========================================
  // LOAN NAME
  // =========================================

  const getLoanName = (type) => {
    const value = normalizeFinanceType(type)

    if (value === 'daily') {
      return t('dailyLoan')
    }

    if (value === 'weekly') {
      return t('weeklyLoan')
    }

    if (value === 'monthly') {
      return t('monthlyLoan')
    }

    if (value === 'interest_only') {
      return t('interestOnlyLoan')
    }

    return type || t('finance')
  }

  // =========================================
  // GET CORRECT PAYMENT RPC
  // =========================================

  const getPaymentRpc = () => {
    const type = normalizeFinanceType(finance?.finance_type)
    return ['daily', 'weekly', 'monthly', 'interest_only'].includes(type)
      ? 'record_agent_payment'
      : null
  }

  // =========================================
  // COLLECTION STATUS
  // =========================================

  const getCollectionStatus = () => {
    const pending = getBalanceForDate(
      finance,
      paymentDate,
      payments,
      adjustments
    )

    const paid =
      Number(
        finance?.paid || 0
      )

    if (pending <= 0) {
      return 'paid'
    }

    if (paid > 0) {
      return 'partiallyPaid'
    }

    return 'pending'
  }

  // =========================================
  // RECORD COLLECTION
  // =========================================

  const recordCollection = async (e) => {
    e.preventDefault()
    if (savingRef.current || loading || !currentAgent?.id || !finance ||
        String(finance.id) !== String(financeId)) return

    const selectedDate = paymentDate
    if (collectionDateUnavailable) {
      notify(
        t(
          'collectionNotAvailableUntil',
          'Collections cannot be recorded until {{date}}.',
          { date: minimumPaymentDate }
        )
      )
      return
    }

    if (!selectedDate) {
      notify(t('selectCollectionDate'))
      return
    }

    const submittedPaymentDate = getValidPaymentDate(selectedDate, finance)
    if (paymentDate !== submittedPaymentDate) {
      setPaymentDate(submittedPaymentDate)
    }

    const amount =
      Number(paymentAmount)

    const paymentLimit = getPaymentLimitForDate(
      finance,
      submittedPaymentDate,
      payments,
      adjustments
    )

    // =========================================
    // BASIC VALIDATION
    // =========================================

    if (
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      notify(
        t('enterValidCollectionAmount')
      )
      return
    }

    if (amount > paymentLimit) {
      notify(
        isInterestOnlyLoan
          ? t('collectionExceedsInterestDue', {
              amount: formatMoney(paymentLimit)
            })
          : t('paymentCannotExceedPending', {
              amount: formatMoney(paymentLimit)
            })
      )
      return
    }

    const alreadyPaidOnDate = payments.some(
      (payment) => String(payment.payment_date || '').slice(0, 10) === String(submittedPaymentDate).slice(0, 10)
    )
    if (alreadyPaidOnDate) {
      notify(t('paymentAlreadyRecordedForDate', 'A payment is already recorded for this date. Please select a different date.'))
      return
    }

    const rpcName =
      getPaymentRpc()

    if (!rpcName) {
      notify(
        t('financeTypeNotSupported')
      )
      return
    }

    // =========================================
    // CONFIRM COLLECTION
    // =========================================

    const confirmPayment =
      window.confirm(
        t('confirmCollection', {
          amount: formatMoney(amount),
          customerName: finance?.customers?.full_name || finance?.name || t('thisCustomer')
        })
      )

    if (!confirmPayment) {
      return
    }

    savingRef.current = true
    setSaving(true)
    let paymentRecorded = false
    const financeRecordId = finance.id
    try {
      let access
      try {
        access = await verifyCollectionAccess(financeId)
        if (String(routeRef.current) !== String(financeId)) return
        if (access.agent.id !== currentAgent.id ||
            access.user.id !== currentAgent.auth_user_id) {
          throw new Error(t('collectionLoginChanged'))
        }
      } catch (accessError) {
        denyCollectionAccess(accessError)
        return
      }
      const verifiedPaymentLimit = getPaymentLimitForDate(
        access.record,
        submittedPaymentDate,
        access.payments,
        access.adjustments
      )
      if (normalizeFinanceType(access.record.finance_type) !==
            normalizeFinanceType(finance.finance_type) ||
          amount > verifiedPaymentLimit) {
        notify(t('collectionFinanceChanged'))
        await loadCollection()
        return
      }

      // =========================================
      // RECORD PAYMENT
      // =========================================

      const { error } =
        await supabase.rpc(
          rpcName,
        {
          p_finance_record_id:
            financeRecordId,

          p_payment_amount:
            amount,

          p_payment_date:
            submittedPaymentDate
        }
      )

      if (error) {
        console.error(
          'COLLECTION ERROR:',
          error
        )

        if (/finance record not found/i.test(error.message || '')) {
          try {
            await verifyCollectionAccess(financeId)
            notify(t('unableRecordCollection', { message: error.message }))
          } catch (accessError) {
            notify(
              t('collectionNoLongerAssigned', {
                loanType: getLoanName(finance?.finance_type)
              })
            )
            console.error('COLLECTION ACCESS ERROR:', accessError)
          }
          await loadCollection()
          setSaving(false)
          return
        }

        notify(
          t('unableRecordCollection', { message: error.message })
        )

        setSaving(false)
        return
      }

      paymentRecorded = true

      // =========================================
      // SUCCESS
      // =========================================

      notify(
        t('collectionRecordedSuccessfully')
      )

      setPaymentAmount('')

      await loadCollection()

    } catch (error) {
      console.error('COLLECTION ERROR:', error)
      notify(paymentRecorded
        ? t('collectionRecordedEvidenceRefreshFailed')
        : (error?.message || t('unableRecordCollectionCheckHistory')))
      if (paymentRecorded) await loadCollection()
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // =========================================
  // LOADING
  // =========================================

  if (loading || (finance && String(finance.id) !== String(financeId))) {
    return (
      <div className="customer-profile-page">
        <p>
          {t('loadingCollection')}
        </p>
      </div>
    )
  }

  if (!finance) {
    return (
      <div className="customer-profile-page">

        <h2>
          {t('financeAccountNotFound')}
        </h2>

        <button
          onClick={() =>
            navigate('/agent')
          }
        >
          ← {t('agentDashboard')}
        </button>

      </div>
    )
  }

  // =========================================
  // PAGE VALUES
  // =========================================

  const customer =
    finance.customers

  const categoryName =
    finance
      .collection_categories
      ?.category_name ||
    t('notAssigned')

  const status =
    getCollectionStatus()

  const financeType = normalizeFinanceType(finance.finance_type)
  const isInterestOnlyLoan = financeType === 'interest_only'

  const pendingForDate = getBalanceForDate(
    finance,
    paymentDate,
    payments,
    adjustments
  )
  const paymentLimitForDate = getPaymentLimitForDate(
    finance,
    paymentDate,
    payments,
    adjustments
  )
  const paidAmount = getCollectedAmount(finance, payments)
  const totalAmount = paidAmount + pendingForDate
  const principalAmount = Number(finance.principal_amount ?? finance.amount ?? 0)
  // Interest accrual is cumulative; the outstanding principal and the
  // per-period interest must be derived separately for payoff figures.
  const principalOutstanding = Number(
    finance.principal_outstanding ?? principalAmount
  )
  const interestRate = Number(finance.interest_rate ?? 0)
  const interestAmount = Number(
    finance.interest_accrual ??
      finance.interest_due ??
      finance.interest_amount ??
      0
  )
  const interestPer30Days = Math.round(
    principalOutstanding * interestRate / 100 * 100
  ) / 100
  const totalRepayment = isInterestOnlyLoan
    ? Number(finance.total_amount ?? principalOutstanding + interestPer30Days)
    : Number(finance.total_amount ?? totalAmount)
  const startDateValue =
    finance.start_date ||
    finance.payment_date ||
    finance.entry_date ||
    ''
  const endingDateValue = finance.ending_date || ''
  const installmentAmount = getInstallmentAmount(finance)
  const durationCount = getPeriodCount(finance)
  const durationLabel = financeType === 'daily'
    ? t('numberOfDays', 'Number of Days')
    : financeType === 'weekly'
      ? t('numberOfWeeks', 'Number of Weeks')
      : financeType === 'monthly'
        ? t('numberOfMonths', 'Number of Months')
        : null
  const installmentLabel = financeType === 'daily'
    ? t('dailyAmount', 'Daily Amount')
    : financeType === 'weekly'
      ? t('weeklyAmount', 'Weekly Amount')
      : financeType === 'monthly'
        ? t('monthlyAmount', 'Monthly Amount')
        : null
  const collectionMonthValue = finance.collection_month || finance.collectionMonth || ''

  // =========================================
  // UI
  // =========================================

  return (
    <div className="customer-profile-page">

      {/* HEADER */}

      <div className="customer-profile-header">

        <div>

          <p>
            {t('appName')}
          </p>

          <h1>
            {t('agentCollection')}
          </h1>

          <span>
            {t('recordManageCustomerCollection')}
          </span>

        </div>

        <button
          type="button"
          onClick={() => navigate('/agent')}
          style={{ background: 'var(--fs-inline-card, #ffffff)', color: '#351078', border: '1px solid var(--fs-inline-border, #c4b5fd)', borderRadius: 10, padding: '0.5rem 0.9rem', fontWeight: 600, cursor: 'pointer' }}
        >
          ← {t('agentDashboard')}
        </button>

      </div>

      {/* CUSTOMER INFORMATION */}

      <div className="daily-manage-section">

        <h2>
          {t('customerInformation')}
        </h2>

        <div className="daily-info-grid">

          <div>
            <span>
              {t('customerName')}
            </span>

            <strong>
              {
                customer?.full_name ||
                finance.name ||
                '-'
              }
            </strong>
          </div>

          <div>
            <span>
              {t('customerId')}
            </span>

            <strong>
              {
                customer?.customer_id ||
                '-'
              }
            </strong>
          </div>

          <div>
            <span>
              {t('phone')}
            </span>

            <strong>
              {
                customer?.phone ||
                '-'
              }
            </strong>
          </div>

          <div>
            <span>
              {t('address')}
            </span>

            <strong>
              {
                customer?.address ||
                '-'
              }
            </strong>
          </div>

        </div>

      </div>

      {/* COLLECTION ASSIGNMENT */}

      <div className="daily-manage-section">

        <h2>
          {t('collectionAssignment')}
        </h2>

        <div
          style={{
            background: 'var(--fs-inline-soft, #eef5ff)',
            padding: '16px',
            borderRadius: '12px'
          }}
        >

          <span>
            {t('collectionCategory')}
          </span>

          <h3
            style={{
              marginBottom: 0
            }}
          >
            {categoryName}
          </h3>

        </div>

      </div>

      {/* LOAN SUMMARY */}

      <div className="daily-manage-section">

        <h2>
          {t('loanSummary', 'Loan Summary')}
        </h2>

        <div className="daily-info-grid">

          <div>
            <span>{t('loanType', 'Loan Type')}</span>
            <strong>{getLoanName(finance.finance_type)}</strong>
          </div>

          <div>
            <span>{t('principal', 'Principal')}</span>
            <strong>₹{formatMoney(principalAmount)}</strong>
          </div>

          <div>
            <span>{t('interestRate', 'Interest Rate')}</span>
            <strong>{interestRate}%</strong>
          </div>

          {isInterestOnlyLoan ? (
            <div>
              <span>{t('interestPer30Days', 'Interest per 30 days')}</span>
              <strong>₹{formatMoney(interestPer30Days)}</strong>
            </div>
          ) : (
            <div>
              <span>{t('interest', 'Interest')}</span>
              <strong>₹{formatMoney(interestAmount)}</strong>
            </div>
          )}

          <div>
            <span>{t('totalRepayment', 'Total Repayment')}</span>
            <strong>₹{formatMoney(totalRepayment)}</strong>
          </div>

          {isInterestOnlyLoan && (
            <div>
              <span>{t('principalDueAtPayoff', 'Principal Due At Payoff')}</span>
              <strong>₹{formatMoney(principalOutstanding)}</strong>
            </div>
          )}

          <div>
            <span>{t('collected', 'Collected')}</span>
            <strong>₹{formatMoney(paidAmount)}</strong>
          </div>

          <div>
            <span>{isInterestOnlyLoan ? t('balanceDue', 'Balance Due') : t('pending', 'Pending')}</span>
            <strong>₹{formatMoney(pendingForDate)}</strong>
          </div>

          {!isInterestOnlyLoan && installmentLabel && (
            <div>
              <span>{installmentLabel}</span>
              <strong>₹{formatMoney(installmentAmount)}</strong>
            </div>
          )}

          <div>
            <span>{t('startDate', 'Start Date')}</span>
            <strong>{formatDate(startDateValue)}</strong>
          </div>

          {!isInterestOnlyLoan && durationLabel && (
            <div>
              <span>{durationLabel}</span>
              <strong>{durationCount || 0}</strong>
            </div>
          )}

          {!isInterestOnlyLoan && (
            <div>
              <span>{t('endingDate', 'Ending Date')}</span>
              <strong>{formatDate(endingDateValue)}</strong>
            </div>
          )}

          <div>
            <span>{isInterestOnlyLoan ? t('nextInterestDue', 'Next Interest Due') : t('nextDueDate', 'Next Due Date')}</span>
            <strong>{formatDate(finance.next_due_date)}</strong>
          </div>

          {financeType === 'monthly' && (
            <div>
              <span>{t('collectionMonth', 'Collection Month')}</span>
              <strong>{collectionMonthValue || t('notSelected', 'Not Selected')}</strong>
            </div>
          )}

          <div>
            <span>{t('collectionCategory', 'Collection Category')}</span>
            <strong>{categoryName}</strong>
          </div>

          <div>
            <span>{t('status', 'Status')}</span>
            <strong>{t(status)}</strong>
          </div>

          <div>
            <span>{t('loanStatus', 'Loan Status')}</span>
            <strong>
              {['active', 'closed'].includes(String(finance.loan_status || 'active').toLowerCase())
                ? t(String(finance.loan_status || 'active').toLowerCase())
                : (finance.loan_status || '-')}
            </strong>
          </div>

        </div>

      </div>

      {/* RECORD COLLECTION */}

      <div className="daily-manage-section">

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '1rem' }}>
          <div>
            <h2 style={{ margin: 0 }}>{t('recordCollection')}</h2>
            <p style={{ margin: '0.25rem 0 0', color: '#5b4b75' }}>
              {isInterestOnlyLoan
                ? t('interestOnlyCollectionHint', 'Easy steps: choose date, enter interest amount, then record.')
                : t('collectionEasyHint', 'Easy steps: choose date, enter amount, then record.')}
            </p>
          </div>
          <div className="agent-collection-pending-chip" style={{ background: 'var(--fs-inline-tint, #f5f3ff)', border: '1px solid var(--fs-inline-border, #ddd6fe)', borderRadius: 12, padding: '0.6rem 0.9rem', minWidth: 180 }}>
            <div style={{ fontSize: '0.8rem', color: '#6d28d9', fontWeight: 600 }}>{t('currentPending')}</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700, color: '#1f2937' }}>₹{formatMoney(pendingForDate)}</div>
          </div>
        </div>

        {pendingForDate > 0 ? (

          <form onSubmit={recordCollection} noValidate>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
              <div className="agent-collection-form-card" style={{ background: 'var(--fs-inline-card, #fff)', border: '1px solid var(--fs-inline-border, #e5e7eb)', borderRadius: 12, padding: '0.75rem' }}>
                <div className="agent-collection-date-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.5rem' }}>
                  <label style={{ display: 'block', fontWeight: 700, color: '#351078' }}>{t('collectionDate')} *</label>
                </div>
                {collectionDateUnavailable ? (
                  <p role="alert" style={{ margin: 0, color: 'var(--fs-inline-warning, #b45309)', background: 'var(--fs-inline-warning-bg, #fffbeb)', border: '1px solid var(--fs-inline-warning-border, #fde68a)', borderRadius: 10, padding: '0.75rem' }}>
                    {t('collectionNotAvailableUntil', 'Collections cannot be recorded until {{date}}.', { date: minimumPaymentDate })}
                  </p>
                ) : (
                  <>
                    <CalendarDatePicker
                      label={t('collectionDate')}
                      min={minimumPaymentDate}
                      max={getLocalDate()}
                      value={getValidPaymentDate(paymentDate, finance)}
                      onChange={(date) => setPaymentDate(getValidPaymentDate(date, finance))}
                      variant="native"
                    />
                    <p style={{ margin: '0.5rem 0 0', fontSize: '0.8rem', color: '#5b6472' }}>
                      {t('collectionDateHelp', 'You can record collections only within the allowed date range.')}
                    </p>
                  </>
                )}
              </div>

              <div className="agent-collection-amount-due-row">
                <div className="agent-collection-form-card agent-collection-amount-card" style={{ background: 'var(--fs-inline-card, #fff)', border: '1px solid var(--fs-inline-border, #e5e7eb)', borderRadius: 12, padding: '14px 16px' }}>
                  <label style={{ display: 'block', fontWeight: 600, margin: 0, fontSize: '0.82rem', lineHeight: 1.2 }}>
                    {isInterestOnlyLoan
                      ? `${t('interestPaymentAmount')} *`
                      : `${t('collectionAmount')} *`}
                  </label>
                  <input
                    className="agent-collection-amount-input"
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={paymentLimitForDate}
                    placeholder={t('enterAmount')}
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    required
                    style={{ width: '100%', boxSizing: 'border-box', padding: '0.5rem 0.7rem', borderRadius: 8, border: '1px solid var(--fs-inline-border, #cbd5e1)', fontSize: '0.95rem' }}
                  />
                  <small style={{ display: 'block', color: '#6b7280', fontSize: '0.75rem', lineHeight: 1.2 }}>
                    {isInterestOnlyLoan
                      ? `${t('maxAmount', 'Max')}: ₹${formatMoney(paymentLimitForDate)}`
                      : `${t('pending', 'Pending')}: ₹${formatMoney(pendingForDate)}`}
                  </small>
                </div>

                {isInterestOnlyLoan ? (
                  <div className="agent-collection-form-card agent-collection-due-card" style={{ background: 'var(--fs-inline-soft, #ecfeff)', border: '1px solid var(--fs-inline-border, #a5f3fc)', borderRadius: 12, padding: '14px 16px' }}>
                    <span style={{ color: '#155e75', fontWeight: 600, fontSize: '0.82rem', lineHeight: 1.2 }}>{t('interestDueOnCollectionDate')}</span>
                    <strong style={{ fontSize: '1rem', color: '#0f172a', lineHeight: 1.2, whiteSpace: 'nowrap' }}>₹{formatMoney(paymentLimitForDate)}</strong>
                  </div>
                ) : (
                  <div className="agent-collection-form-card agent-collection-status-card" style={{ background: 'var(--fs-inline-soft, #f0fdf4)', border: '1px solid var(--fs-inline-border, #bbf7d0)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '0.2rem' }}>
                    <span style={{ color: '#166534', fontWeight: 600, fontSize: '0.9rem' }}>{t('status')}</span>
                    <strong style={{ fontSize: '1.05rem', color: '#0f172a' }}>{t(status)}</strong>
                  </div>
                )}
              </div>
            </div>

            <div style={{ marginTop: '1rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', background: 'var(--fs-inline-soft, #f8fafc)', border: '1px solid var(--fs-inline-border, #e5e7eb)', borderRadius: 12, padding: '0.9rem 1rem' }}>
              <div>
                <div style={{ color: '#475569', fontSize: '0.9rem' }}>{t('readyToRecord', 'Ready to record')}</div>
                <div style={{ fontWeight: 700, color: '#1f2937' }}>
                  {isInterestOnlyLoan ? t('interestPaymentAmount', 'Interest payment amount') : t('collectionAmount', 'Collection amount')} : ₹{formatMoney(Number(paymentAmount || 0))}
                </div>
              </div>
              <button
                className="agent-collection-submit"
                type="submit"
                disabled={saving}
                style={{ background: saving ? '#86efac' : '#16a34a', color: '#fff', border: '1px solid #16a34a', borderRadius: 12, padding: '0.75rem 1.2rem', fontWeight: 700, fontSize: '1rem', cursor: saving ? 'not-allowed' : 'pointer', minWidth: 220 }}
              >
                {saving ? t('recording') : t('recordCollection')}
              </button>
            </div>
          </form>

        ) : (
          <div style={{ padding: '16px', background: 'var(--fs-inline-soft, #ecfdf5)', border: '1px solid var(--fs-inline-border, #bbf7d0)', borderRadius: 12 }}>
            <strong style={{ color: '#166534' }}>✅ {t('collectionCompleted')}</strong>
          </div>
        )}

      </div>

      <EvidenceHistory financeId={finance?.id} payments={payments} />

      {/* COLLECTION HISTORY */}

      <div className="daily-manage-section">

        <h2>
          {t('collectionHistory')}
        </h2>

        {payments.length === 0 ? (

          <div className="no-payment-history">
            {t('noCollectionHistoryFound')}
          </div>

        ) : (

          <div className="collections-table-wrap">

            <table className="collections-table">

              <thead>

                <tr>

                  <th
                    style={{
                      textAlign: 'left',
                      padding: '12px'
                    }}
                  >
                    {t('date')}
                  </th>

                  <th
                    style={{
                      textAlign: 'left',
                      padding: '12px'
                    }}
                  >
                    {t('amount')}
                  </th>

                  <th
                    style={{
                      textAlign: 'left',
                      padding: '12px'
                    }}
                  >
                    {t('balanceBefore')}
                  </th>

                  <th
                    style={{
                      textAlign: 'left',
                      padding: '12px'
                    }}
                  >
                    {t('balanceAfter')}
                  </th>

                </tr>

              </thead>

              <tbody>

                {payments.map(
                  (payment) => (

                    <tr
                      key={
                        payment.id
                      }
                    >

                      <td
                        style={{
                          padding:
                            '12px'
                        }}
                      >
                        {formatDate(
                          payment.payment_date
                        )}
                      </td>

                      <td
                        style={{
                          padding:
                            '12px'
                        }}
                      >
                        ₹{formatMoney(
                          payment.payment_amount
                        )}
                      </td>

                      <td
                        style={{
                          padding:
                            '12px'
                        }}
                      >
                        ₹{formatMoney(
                          payment.balance_before
                        )}
                      </td>

                      <td
                        style={{
                          padding:
                            '12px'
                        }}
                      >
                        ₹{formatMoney(
                          payment.balance_after
                        )}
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

export default AgentCollection
