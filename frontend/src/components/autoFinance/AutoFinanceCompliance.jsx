import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notify } from '../../utils/notify'
import {
  listVerificationDocuments,
  saveVehicleVerification,
  setDocumentVerification,
  uploadVerificationDocument,
  setEndorsementStatus,
  listEndorsementHistory,
  saveCommissionLoan,
  listCommissionLoans,
  listCommissionInstallments,
  updateCommissionInstallment,
  listRepaymentTerms,
  saveRepaymentTerms,
  listRepaymentInstallments,
  updateInstallmentPayment,
  listPenaltyRules,
  savePenaltyRule,
  accruePenalty,
  waivePenalty,
  listRecentPenalties,
  listRecoveryCases,
  createRecoveryCaseForVehicle,
  assignRecoveryCase,
  listAutoFinanceAgents,
  setCeaseStatus,
  linkPenaltyToCease,
  listCeasePenaltyLinks
} from '../../services/autoFinanceCompliance'
import { listInsurancePolicies, upsertInsurancePolicy, listNocRequests, saveNocRequest, updateNocRequestStatus, canTransitionNoc } from '../../services/autoFinance'
import { buildFlexibleRepaymentSchedule, calculateCommission, computePenalty } from '../../utils/autoFinanceCalc'

const BUCKET_HINT = 'auto-finance-documents'

const DOC_TYPES = [
  ['aadhar', 'Aadhaar Card Upload'], ['rc_book', 'RC Book Upload'], ['mparivahan', 'mParivahan Proof'],
  ['challan', 'Challan Proof'], ['car_details', 'Car Details'], ['do_sheet', 'DO Sheet Upload'], ['jameen_proof', 'Jameen Proof (Guarantor/Collateral)']
]

const STATUS_OPTIONS = (t, values) => values.map((v) => ({ value: v, label: t(v, { defaultValue: v }) }))

async function loadComplianceData(vehicleId, financeRecordId, setters) {
  if (!vehicleId) return
  const [docs, pens, rules, terms, endorsement, cases, commissionLoans] = await Promise.all([
    listVerificationDocuments(vehicleId),
    listRecentPenalties({ vehicleId, financeRecordId }),
    listPenaltyRules(),
    listRepaymentTerms({ financeRecordId }),
    listEndorsementHistory(vehicleId),
    listRecoveryCases(vehicleId),
    listCommissionLoans(vehicleId)
  ])

  if (docs.error) notify(docs.error.message || 'Failed to load documents')
  else setters.setDocuments(docs.data || [])
  if (pens.error) notify(pens.error.message || 'Failed to load penalties')
  else setters.setPenalties(pens.data || [])
  if (rules.error) notify(rules.error.message || 'Failed to load penalty rules')
  else setters.setRules(rules.data || [])
  if (terms.error) notify(terms.error.message || 'Failed to load repayment terms')
  else setters.setTerms(terms.data || [])
  if (endorsement.error) notify(endorsement.error.message || 'Failed to load endorsement history')
  else setters.setEndorsementHistory(endorsement.data || [])
  if (cases.error) notify(cases.error.message || 'Failed to load recovery cases')
  else setters.setRecoveryCases(cases.data || [])
  if (commissionLoans.error) notify(commissionLoans.error.message || 'Failed to load commission loans')
  else setters.setCommissionLoanId(commissionLoans.data?.[0]?.id || '')

  const latestCommissionLoan = commissionLoans.data?.[0]
  if (latestCommissionLoan) {
    const commissionItems = await listCommissionInstallments(latestCommissionLoan.id)
    if (commissionItems.error) notify(commissionItems.error.message || 'Failed to load commission installments')
    else setters.setCommissionInstallments(commissionItems.data || [])
  } else {
    setters.setCommissionInstallments([])
  }

  const firstTerm = terms.data?.[0]
  if (firstTerm) {
    const installments = await listRepaymentInstallments(firstTerm.id)
    if (installments.error) notify(installments.error.message || 'Failed to load installments')
    else setters.setInstallments(installments.data || [])
  } else {
    setters.setInstallments([])
  }

  const firstCase = cases.data?.[0]
  setters.setSelectedCaseId(firstCase?.id || '')
  if (firstCase) {
    const links = await listCeasePenaltyLinks(firstCase.id)
    if (links.error) notify(links.error.message || 'Failed to load linked penalties')
    else setters.setCeaseLinks(links.data || [])
  } else {
    setters.setCeaseLinks([])
  }
}

function AutoFinanceCompliance({ vehicle }) {
  const { t } = useTranslation()
  const [verification, setVerification] = useState({})
  const [documents, setDocuments] = useState([])
  const [penalties, setPenalties] = useState([])
  const [rules, setRules] = useState([])
  const [terms, setTerms] = useState([])
  const [installments, setInstallments] = useState([])
  const [endorsementHistory, setEndorsementHistory] = useState([])
  const [recoveryCases, setRecoveryCases] = useState([])
  const [agents, setAgents] = useState([])
  const [ceaseLinks, setCeaseLinks] = useState([])
  const [selectedCaseId, setSelectedCaseId] = useState('')
  const [tab, setTab] = useState('kyc')
  const [insurancePolicies, setInsurancePolicies] = useState([])
  const [insuranceForm, setInsuranceForm] = useState({ id: '', providerName: '', policyNumber: '', policyType: 'comprehensive', premiumAmount: '', startDate: '', expiryDate: '', status: 'active', notes: '' })
  const [nocRequests, setNocRequests] = useState([])
  const [nocForm, setNocForm] = useState({ reason: '' })
  const [busy, setBusy] = useState(false)

  const [commission, setCommission] = useState({ principal: '', ratePerLakh: 2000, installments: 12, financeRecordId: '', startDate: '' })
  const [commissionResult, setCommissionResult] = useState(null)
  const [commissionLoanId, setCommissionLoanId] = useState('')
  const [commissionInstallments, setCommissionInstallments] = useState([])
  const [commissionInstallmentEdits, setCommissionInstallmentEdits] = useState({})
  const [repayment, setRepayment] = useState({ scheduleType: 'monthly', principal: '', interestRate: 0, installments: 12, balloonAmount: 0, graceDays: 0, startDate: '', effectiveFrom: '', adjustmentReason: '', installmentAmount: '' })
  const [penaltyRule, setPenaltyRule] = useState({ name: 'Overdue penalty', appliesTo: 'overdue', calcType: 'percent_per_day', value: 0.5, graceDays: 0, capAmount: '' })
  const [penaltyAccrual, setPenaltyAccrual] = useState({ ruleId: '', dueDate: '', asOfDate: '', baseAmount: '', daysOverdue: '' })
  const [penaltyPreview, setPenaltyPreview] = useState({ calcType: 'percent_per_day', value: 0.5, daysOverdue: 0, baseAmount: 0, graceDays: 0, capAmount: '' })
  const [recovery, setRecovery] = useState({ reason: '', ceaseStatus: 'not_ceased', ceasedOn: '', ceaseReference: '', notes: '', penaltyId: '', assignedAgentId: '' })
  const [endorsement, setEndorsement] = useState({ reference: '', notes: '' })
  const [installmentEdits, setInstallmentEdits] = useState({})
  const [adjustment, setAdjustment] = useState({ fromId: '', reason: '' })

  const commissionCalc = useMemo(() => calculateCommission(commission), [commission])
  const repaymentPreview = useMemo(() => buildFlexibleRepaymentSchedule(repayment), [repayment])
  const autoDaysOverdue = useMemo(() => {
    if (!penaltyAccrual.dueDate) return null
    const asOf = penaltyAccrual.asOfDate ? new Date(`${penaltyAccrual.asOfDate}T00:00:00Z`) : new Date()
    const due = new Date(`${penaltyAccrual.dueDate}T00:00:00Z`)
    const diff = Math.floor((asOf - due) / 86400000)
    return Number.isFinite(diff) ? Math.max(0, diff) : null
  }, [penaltyAccrual.dueDate, penaltyAccrual.asOfDate])
  const selectedRule = rules.find((r) => String(r.id) === String(penaltyAccrual.ruleId))
  const accrualPreview = useMemo(() => {
    if (!selectedRule) return null
    return computePenalty({
      calcType: selectedRule.calc_type,
      value: selectedRule.value,
      daysOverdue: penaltyAccrual.daysOverdue !== '' && penaltyAccrual.daysOverdue != null ? Number(penaltyAccrual.daysOverdue) : (autoDaysOverdue || 0),
      baseAmount: penaltyAccrual.baseAmount,
      graceDays: selectedRule.grace_days,
      capAmount: selectedRule.cap_amount
    })
  }, [selectedRule, penaltyAccrual.daysOverdue, penaltyAccrual.baseAmount, autoDaysOverdue])

  const setters = useMemo(() => ({
    setDocuments, setPenalties, setRules, setTerms, setInstallments,
    setEndorsementHistory, setRecoveryCases, setCeaseLinks, setSelectedCaseId,
    setCommissionLoanId, setCommissionInstallments
  }), [])
  const refreshInsuranceNoc = async (vehicleId = vehicle?.id) => {
    if (!vehicleId) { setInsurancePolicies([]); setNocRequests([]); return }
    const [ins, noc] = await Promise.all([listInsurancePolicies(vehicleId), listNocRequests(vehicleId)])
    if (ins.error) notify(ins.error.message || 'Failed to load insurance')
    else setInsurancePolicies(ins.data || [])
    if (noc.error) notify(noc.error.message || 'Failed to load NOC requests')
    else setNocRequests(noc.data || [])
  }
  const refresh = () => { loadComplianceData(vehicle?.id, vehicle?.finance_record_id, setters); refreshInsuranceNoc(vehicle?.id) }

  useEffect(() => {
    loadComplianceData(vehicle?.id, vehicle?.finance_record_id, setters)
    refreshInsuranceNoc(vehicle?.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle?.id, vehicle?.finance_record_id, setters])

  useEffect(() => {
    let active = true
    listAutoFinanceAgents().then(({ data, error }) => {
      if (!active) return
      if (error) {
        console.warn('Unable to load agents for Auto Finance recovery assignment:', error.message)
        setAgents([])
        return
      }
      setAgents(data || [])
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    const selected = recoveryCases.find((c) => String(c.id) === String(selectedCaseId))
    setRecovery((prev) => ({
      ...prev,
      assignedAgentId: selected?.assigned_agent_id ? String(selected.assigned_agent_id) : ''
    }))
  }, [selectedCaseId, recoveryCases])

  useEffect(() => {
    if (!vehicle) return
    setVerification({
      registrationNumber: vehicle.registration_number || '',
      noFineNoCase: Boolean(vehicle.no_fine_no_case),
      challanStatus: vehicle.challan_status || 'pending',
      challanReference: vehicle.challan_reference || '',
      aadharNumber: vehicle.aadhar_number || '',
      aadharVerificationStatus: vehicle.aadhar_verification_status || 'pending',
      mparivahanReference: vehicle.mparivahan_reference || '',
      mparivahanVerificationStatus: vehicle.mparivahan_verification_status || 'pending',
      rcBookVerificationStatus: vehicle.rc_book_verification_status || 'pending',
      rcFinanceBankName: vehicle.rc_finance_bank_name || '',
      rcCustomerMatch: Boolean(vehicle.rc_customer_match),
      rcBankNameMatch: Boolean(vehicle.rc_bank_name_match),
      documentSubmissionStatus: vehicle.document_submission_status || 'pending'
    })
    setCommission((p) => ({ ...p, financeRecordId: vehicle.finance_record_id || '' }))
    setPenaltyAccrual((p) => ({ ...p, baseAmount: p.baseAmount || '' }))
  }, [vehicle])

  useEffect(() => {
    if (!rules.length && !penaltyAccrual.ruleId) return
    if (!penaltyAccrual.ruleId && rules[0]) setPenaltyAccrual((p) => ({ ...p, ruleId: rules[0].id }))
  }, [rules, penaltyAccrual.ruleId])

  const setV = (key) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    setVerification((prev) => ({ ...prev, [key]: value }))
  }

  const saveVerification = async (e) => {
    e.preventDefault()
    if (!vehicle?.id || busy) return
    setBusy(true)
    const { error } = await saveVehicleVerification(vehicle.id, verification)
    setBusy(false)
    if (error) notify(error.message || 'Failed to save verification')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const uploadDoc = async (documentType, file) => {
    if (!file || !vehicle?.id) return
    setBusy(true)
    const { error } = await uploadVerificationDocument({ vehicleId: vehicle.id, documentType, file })
    setBusy(false)
    if (error) notify(error.message || 'Upload failed')
    else { notify(t('documentUploaded', 'Document uploaded.')); refresh() }
  }

  const verifyDoc = async (doc, status) => {
    setBusy(true)
    const { error } = await setDocumentVerification(doc.id, status, '')
    setBusy(false)
    if (error) notify(error.message || 'Verification failed')
    else refresh()
  }

  const saveEndorsement = async (status) => {
    if (!vehicle?.id) return
    setBusy(true)
    const { error } = await setEndorsementStatus(vehicle.id, status, endorsement.reference, endorsement.notes)
    setBusy(false)
    if (error) notify(error.message || 'Failed to update endorsement')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const saveCommission = async (e) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const { data, error } = await saveCommissionLoan({
      vehicleId: vehicle?.id || null,
      financeRecordId: commission.financeRecordId || null,
      principalAmount: commission.principal,
      ratePerLakh: commission.ratePerLakh,
      installments: commission.installments,
      startDate: commission.startDate || null
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to save commission')
    else {
      setCommissionResult(data)
      setCommissionLoanId(data.id)
      const items = await listCommissionInstallments(data.id)
      setCommissionInstallments(items.data || [])
      notify(t('saved', 'Saved.'))
    }
  }

  const saveCommissionInstallment = async (item) => {
    const edit = commissionInstallmentEdits[item.id] || {}
    setBusy(true)
    const { error } = await updateCommissionInstallment(
      item.id,
      edit.paidAmount ?? item.paid_amount,
      edit.paymentStatus ?? item.payment_status
    )
    setBusy(false)
    if (error) notify(error.message || 'Failed to update commission installment')
    else {
      notify(t('saved', 'Saved.'))
      setCommissionInstallmentEdits((prev) => ({ ...prev, [item.id]: {} }))
      refresh()
    }
  }

  const saveRepayment = async (e) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const { error } = await saveRepaymentTerms({
      ...repayment,
      vehicleId: vehicle?.id || null,
      financeRecordId: commission.financeRecordId || vehicle?.finance_record_id || null
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to save repayment schedule')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const markInstallment = async (item, status) => {
    setBusy(true)
    const { error } = await updateInstallmentPayment(item.id, status === 'paid' ? item.due_amount : item.paid_amount, status)
    setBusy(false)
    if (error) notify(error.message || 'Failed to update installment')
    else refresh()
  }

  const saveInstallment = async (item) => {
    const edit = installmentEdits[item.id] || {}
    const paidAmount = edit.paidAmount ?? item.paid_amount
    const paymentStatus = edit.paymentStatus ?? item.payment_status
    const dueDate = edit.dueDate ?? item.due_date
    const dueAmount = edit.dueAmount ?? item.due_amount
    setBusy(true)
    const { error } = await updateInstallmentPayment(item.id, paidAmount, paymentStatus, {
      adjustmentFromId: adjustment.fromId && Number(adjustment.fromId) !== item.id ? adjustment.fromId : null,
      adjustmentReason: adjustment.reason,
      dueDate,
      dueAmount
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to update installment')
    else {
      notify(t('saved', 'Saved.'))
      setInstallmentEdits((prev) => ({ ...prev, [item.id]: {} }))
      refresh()
    }
  }

  const saveRule = async (e) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const { error } = await savePenaltyRule(penaltyRule)
    setBusy(false)
    if (error) notify(error.message || 'Failed to save penalty rule')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const accrue = async (e) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const { error } = await accruePenalty({
      ...penaltyAccrual,
      vehicleId: vehicle?.id || null,
      financeRecordId: commission.financeRecordId || vehicle?.finance_record_id || null
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to accrue penalty')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const waive = async (penalty) => {
    setBusy(true)
    const { error } = await waivePenalty(penalty.id, t('waivedByAdmin', 'Waived by admin'))
    setBusy(false)
    if (error) notify(error.message || 'Failed to waive penalty')
    else refresh()
  }

  const createCase = async () => {
    if (!vehicle?.id || busy) return
    setBusy(true)
    const { error } = await createRecoveryCaseForVehicle({
      vehicleId: vehicle.id,
      financeRecordId: vehicle.finance_record_id || null,
      reason: recovery.reason,
      assignedAgentId: recovery.assignedAgentId || null
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to create recovery case')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const updateCease = async () => {
    if (!selectedCaseId || busy) return
    setBusy(true)
    const { error } = await setCeaseStatus(selectedCaseId, recovery.ceaseStatus, {
      ceasedOn: recovery.ceasedOn || null,
      reference: recovery.ceaseReference,
      notes: recovery.notes
    })
    setBusy(false)
    if (error) notify(error.message || 'Failed to update cease status')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const linkPenalty = async () => {
    if (!selectedCaseId || !recovery.penaltyId || busy) return
    setBusy(true)
    const { error } = await linkPenaltyToCease(selectedCaseId, recovery.penaltyId)
    setBusy(false)
    if (error) notify(error.message || 'Failed to link penalty')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const saveCaseAssignment = async () => {
    if (!selectedCaseId || busy) return
    setBusy(true)
    const { error } = await assignRecoveryCase(selectedCaseId, recovery.assignedAgentId || null)
    setBusy(false)
    if (error) notify(error.message || 'Failed to assign recovery case')
    else { notify(t('saved', 'Saved.')); refresh() }
  }

  const renewalAlertStatus = (policy) => {
    if (!policy?.expiry_date) return { label: t('unknown', 'Unknown'), tone: '#6b7280' }
    const days = Math.ceil((new Date(`${policy.expiry_date}T00:00:00Z`) - new Date()) / 86400000)
    if (policy.status === 'expired' || days < 0) return { label: t('expired', 'Expired'), tone: '#dc2626' }
    if (days <= 30) return { label: t('dueSoon', 'Due soon') + ` (${days}d)`, tone: '#d97706' }
    return { label: t('ok', 'OK') + ` (${days}d)`, tone: '#351078' }
  }

  const saveInsurance = async (e) => {
    e.preventDefault()
    if (!vehicle?.id || busy) return
    setBusy(true)
    const { error } = await upsertInsurancePolicy({ ...insuranceForm, vehicleId: vehicle.id })
    setBusy(false)
    if (error) notify(error.message || 'Failed to save insurance policy')
    else {
      notify(t('saved', 'Saved.'))
      setInsuranceForm({ id: '', providerName: '', policyNumber: '', policyType: 'comprehensive', premiumAmount: '', startDate: '', expiryDate: '', status: 'active', notes: '' })
      refreshInsuranceNoc()
    }
  }

  const editInsurance = (p) => setInsuranceForm({
    id: p.id,
    providerName: p.provider_name || '',
    policyNumber: p.policy_number || '',
    policyType: p.policy_type || 'comprehensive',
    premiumAmount: p.premium_amount ?? '',
    startDate: p.start_date || '',
    expiryDate: p.expiry_date || '',
    status: p.status || 'active',
    notes: p.notes || ''
  })

  const createNoc = async () => {
    if (!vehicle?.id || busy) return
    setBusy(true)
    const { error } = await saveNocRequest({ vehicleId: vehicle.id, financeRecordId: vehicle.finance_record_id || null, reason: nocForm.reason })
    setBusy(false)
    if (error) notify(error.message || 'Failed to create NOC request')
    else { notify(t('saved', 'Saved.')); setNocForm({ reason: '' }); refreshInsuranceNoc() }
  }

  const moveNoc = async (req, to) => {
    if (busy) return
    setBusy(true)
    const { error } = await updateNocRequestStatus(req, to, nocForm.reason || '')
    setBusy(false)
    if (error) notify(error.message || 'Failed to update NOC status')
    else { notify(t('saved', 'Saved.')); refreshInsuranceNoc() }
  }

  const selectedCase = recoveryCases.find((c) => c.id === selectedCaseId)

  const tabs = [
    { id: 'kyc', label: t('verificationKycTab', 'KYC & Documents') },
    { id: 'loan', label: t('loanRepaymentTab', 'Loan & Repayment') },
    { id: 'penalty', label: t('penaltyTab', 'Penalties') },
    { id: 'lifecycle', label: t('lifecycleTab', 'Endorsement / NOC / Recovery') },
    { id: 'insurance', label: t('insuranceTab', 'Insurance') }
  ]
  const show = (id) => (tab === id ? undefined : { display: 'none' })
  const tabBtn = (id, label) => {
    const active = tab === id
    return (
      <button
        key={id}
        type="button"
        onClick={() => setTab(id)}
        style={{
          width: 'auto', minWidth: 0, padding: '8px 14px', borderRadius: 999, cursor: 'pointer',
          border: active ? '1px solid #351078' : '1px solid #e5e7eb',
          background: active ? '#351078' : '#f8fafc',
          color: active ? '#ffffff' : '#351078',
          fontWeight: 600, fontSize: 13
        }}
      >
        {label}
      </button>
    )
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="daily-manage-section" style={{ padding: 12 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {tabs.map((item) => tabBtn(item.id, item.label))}
        </div>
        <p style={{ margin: '10px 0 0', color: '#52657a', fontSize: 13 }}>{t('autoFinancePanelsHelp', 'Select a section to manage KYC, loans, penalties, lifecycle, or insurance for the selected vehicle.')}</p>
      </div>

      <form className="daily-manage-section" onSubmit={saveVerification} style={show('kyc')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('verificationKyc', 'Verification & KYC Documents')}</h3>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('registrationNumber', 'Vehicle Registration Number')}</span><input value={verification.registrationNumber || ''} onChange={setV('registrationNumber')} placeholder="KA-01-AB-1234" /></label>
          <label className="form-group"><span>{t('mparivahanVerification', 'mParivahan verification')}</span>
            <select value={verification.mparivahanVerificationStatus || 'pending'} onChange={setV('mparivahanVerificationStatus')}>
              {STATUS_OPTIONS(t, ['pending','verified','rejected']).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <small><a href="https://mparivahan.gov.in/mparivahan/" target="_blank" rel="noreferrer">mParivahan check ↗</a></small>
          </label>
          <label className="form-group"><span>{t('mparivahanReference', 'mParivahan reference')}</span><input value={verification.mparivahanReference || ''} onChange={setV('mparivahanReference')} placeholder="Reference / screenshot ID" /></label>
          <label className="checkbox-field"><input type="checkbox" checked={Boolean(verification.noFineNoCase)} onChange={setV('noFineNoCase')} /><span>{t('noFineNoCase', 'No fine, no case')}</span></label>
          <label className="form-group"><span>{t('challanStatus', 'Challan verification status')}</span><select value={verification.challanStatus || 'pending'} onChange={setV('challanStatus')}>{STATUS_OPTIONS(t, ['pending','verified','flagged','cleared']).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="form-group"><span>{t('challanReference', 'Challan reference')}</span><input value={verification.challanReference || ''} onChange={setV('challanReference')} /></label>
          <label className="form-group"><span>{t('aadharNumber', 'Customer Aadhar number')}</span><input value={verification.aadharNumber || ''} onChange={setV('aadharNumber')} /></label>
          <label className="form-group"><span>{t('aadharVerification', 'Aadhar verification status')}</span><select value={verification.aadharVerificationStatus || 'pending'} onChange={setV('aadharVerificationStatus')}>{STATUS_OPTIONS(t, ['pending','verified','rejected']).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="form-group"><span>{t('rcBookVerification', 'RC Book verification')}</span><select value={verification.rcBookVerificationStatus || 'pending'} onChange={setV('rcBookVerificationStatus')}>{STATUS_OPTIONS(t, ['pending','verified','rejected']).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="form-group"><span>{t('financeBankNameOnRc', 'Finance/bank name on RC')}</span><input value={verification.rcFinanceBankName || ''} onChange={setV('rcFinanceBankName')} /></label>
          <label className="checkbox-field"><input type="checkbox" checked={Boolean(verification.rcCustomerMatch)} onChange={setV('rcCustomerMatch')} /><span>{t('rcCustomerDataVerified', 'Customer data confirmed on RC')}</span></label>
          <label className="checkbox-field"><input type="checkbox" checked={Boolean(verification.rcBankNameMatch)} onChange={setV('rcBankNameMatch')} /><span>{t('rcBankNameVerified', 'Finance/bank name listed and verified on RC')}</span></label>
          <label className="form-group"><span>{t('documentSubmission', 'Document submission status')}</span><select value={verification.documentSubmissionStatus || 'pending'} onChange={setV('documentSubmissionStatus')}>{STATUS_OPTIONS(t, ['pending','partial','submitted','verified']).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        </div>
        <p style={{ marginTop: 10, color: '#52657a' }}>
          {t('rcValidationSummary', 'RC validation')}: {verification.rcCustomerMatch ? t('customerDataConfirmed', 'customer data confirmed') : t('customerDataPending', 'customer data pending')} • {verification.rcBankNameMatch ? t('bankNameConfirmed', 'finance/bank name confirmed') : t('bankNamePending', 'finance/bank name pending')}
        </p>
        <button type="submit" className="login-button" disabled={busy || !vehicle?.id} style={{ width: 'auto', minWidth: 150, marginTop: 12 }}>{t('save', 'Save')}</button>
      </form>

      <div className="daily-manage-section" style={show('kyc')}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: 12 }}>
          <div>
            <h3 style={{ marginTop: 0, marginBottom: 6 }}>{t('documentUploads', 'Document uploads & tracking')}</h3>
            <p style={{ color: '#52657a', margin: 0, fontSize: 13 }}>{t('documentBucketHint', 'Files are stored privately in {{bucket}} and tracked below.', { bucket: BUCKET_HINT })}</p>
          </div>
          <span style={{ fontSize: 12, color: '#52657a', background: '#f8fafc', border: '1px solid #e5e7eb', borderRadius: 999, padding: '4px 10px' }}>
            {documents.filter((d) => d.verification_status === 'verified').length}/{DOC_TYPES.length} {t('verified', 'verified')}
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          {DOC_TYPES.map(([type, label]) => {
            const doc = documents.find((d) => d.document_type === type)
            const status = doc?.verification_status || 'missing'
            const tone = status === 'verified' ? '#351078' : status === 'rejected' ? '#dc2626' : status === 'uploaded' || status === 'pending' ? '#b45309' : '#52657a'
            const bg = status === 'verified' ? '#f3effb' : status === 'rejected' ? '#fef2f2' : status === 'uploaded' || status === 'pending' ? '#fffbeb' : '#f8fafc'
            return (
              <div key={type} style={{ border: '1px solid #e5e7eb', borderRadius: 10, padding: '10px 12px', background: '#f8fafc', display: 'grid', gap: 6, minWidth: 0, overflow: 'hidden' }}>
                <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                  <span style={{ fontWeight: 600, color: '#2d3b53', fontSize: 13, lineHeight: 1.25, minWidth: 0, wordBreak: 'break-word' }}>{t(type, label)}</span>
                  <span style={{ fontSize: 10, fontWeight: 700, color: tone, background: bg, border: '1px solid #e5e7eb', borderRadius: 999, padding: '2px 7px', textTransform: 'capitalize', whiteSpace: 'nowrap', width: 'fit-content' }}>
                    {doc ? t(status, { defaultValue: status }) : t('notUploaded', 'Not uploaded')}
                  </span>
                </div>
                <input type="file" style={{ fontSize: 11, width: '100%', maxWidth: '100%', minWidth: 0, color: '#2d3b53' }} onChange={(e) => uploadDoc(type, e.target.files?.[0])} disabled={busy || !vehicle?.id} />
                <div style={{ fontSize: 11, color: '#52657a', minHeight: 16, wordBreak: 'break-word', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {doc?.file_name || t('noFileSelected', 'No file uploaded yet')}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {doc?.view_url && <a href={doc.view_url} target="_blank" rel="noreferrer" className="back-button" style={{ textDecoration: 'none', padding: '4px 8px', fontSize: 11, lineHeight: 1.2 }}>{t('viewDocument', 'View')}</a>}
                  {doc && doc.verification_status !== 'verified' && <button type="button" className="back-button" style={{ padding: '4px 8px', fontSize: 11, lineHeight: 1.2 }} onClick={() => verifyDoc(doc, 'verified')}>{t('markVerified', 'Verify')}</button>}
                  {doc && doc.verification_status !== 'rejected' && <button type="button" className="back-button" style={{ padding: '4px 8px', fontSize: 11, lineHeight: 1.2 }} onClick={() => verifyDoc(doc, 'rejected')}>{t('markRejected', 'Reject')}</button>}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <form className="daily-manage-section" onSubmit={saveCommission} style={show('loan')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('commissionLoan', 'Monthly Commission Loan')}</h3>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('financeRecordId', 'Finance record (optional)')}</span><input value={commission.financeRecordId} onChange={(e) => setCommission((p) => ({ ...p, financeRecordId: e.target.value }))} /></label>
          <label className="form-group"><span>{t('principal', 'Principal')}</span><input type="number" value={commission.principal} onChange={(e) => setCommission((p) => ({ ...p, principal: e.target.value }))} /></label>
          <label className="form-group"><span>{t('commissionRatePerLakh', 'Commission per ₹1,00,000')}</span><input type="number" value={commission.ratePerLakh} onChange={(e) => setCommission((p) => ({ ...p, ratePerLakh: e.target.value }))} placeholder="2000" /></label>
          <label className="form-group"><span>{t('installments', 'Installments')}</span><input type="number" value={commission.installments} onChange={(e) => setCommission((p) => ({ ...p, installments: e.target.value }))} /></label>
          <label className="form-group"><span>{t('startDate', 'Start date')}</span><input type="date" value={commission.startDate} onChange={(e) => setCommission((p) => ({ ...p, startDate: e.target.value }))} /></label>
        </div>
        <p>{t('commissionResult', 'Commission')}: <strong>₹{commissionCalc.commissionAmount}</strong> • {t('installmentAmount', 'Installment')}: <strong>₹{commissionCalc.installmentAmount}</strong></p>
        <button type="submit" className="login-button" disabled={busy} style={{ width: 'auto', minWidth: 150 }}>{t('save', 'Save')}</button>
        {commissionResult && <span style={{ marginLeft: 12, color: '#351078' }}>{t('saved', 'Saved.')}</span>}
        {commissionInstallments.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <strong>{t('commissionSchedule', 'Commission installment schedule')}{commissionLoanId ? ` • #${commissionLoanId}` : ''}</strong>
            <table className="daily-table" style={{ marginTop: 8 }}>
              <thead><tr><th>#</th><th>{t('dueDate', 'Due date')}</th><th>{t('dueAmount', 'Due')}</th><th>{t('paidAmount', 'Paid')}</th><th>{t('paymentStatus', 'Status')}</th><th>{t('actions', 'Actions')}</th></tr></thead>
              <tbody>
                {commissionInstallments.map((item) => {
                  const edit = commissionInstallmentEdits[item.id] || {}
                  return (
                    <tr key={item.id}>
                      <td>{item.installment_number}</td><td>{item.due_date}</td><td>₹{item.due_amount}</td>
                      <td><input type="number" style={{ width: 110 }} value={edit.paidAmount ?? item.paid_amount} onChange={(e) => setCommissionInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], paidAmount: e.target.value } }))} /></td>
                      <td>
                        <select value={edit.paymentStatus ?? item.payment_status} onChange={(e) => setCommissionInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], paymentStatus: e.target.value } }))}>
                          {['pending','partial','paid','overdue','waived'].map((status) => <option key={status} value={status}>{t(status, { defaultValue: status })}</option>)}
                        </select>
                      </td>
                      <td><button type="button" className="back-button" disabled={busy} onClick={() => saveCommissionInstallment(item)}>{t('apply', 'Apply')}</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </form>

      <form className="daily-manage-section" onSubmit={saveRepayment} style={show('loan')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('flexibleRepayment', 'Flexible repayment schedule')}</h3>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('scheduleType', 'Schedule type')}</span><select value={repayment.scheduleType} onChange={(e) => setRepayment((p) => ({ ...p, scheduleType: e.target.value }))}>{['daily','weekly','monthly','custom','balloon','step_up','step_down'].map((s) => <option key={s} value={s}>{t(s, { defaultValue: s })}</option>)}</select></label>
          <label className="form-group"><span>{t('principal', 'Principal')}</span><input type="number" value={repayment.principal} onChange={(e) => setRepayment((p) => ({ ...p, principal: e.target.value }))} /></label>
          <label className="form-group"><span>{t('interestRate', 'Interest %')}</span><input type="number" value={repayment.interestRate} onChange={(e) => setRepayment((p) => ({ ...p, interestRate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('installments', 'Installments')}</span><input type="number" value={repayment.installments} onChange={(e) => setRepayment((p) => ({ ...p, installments: e.target.value }))} /></label>
          <label className="form-group"><span>{t('installmentAmount', 'Installment override')}</span><input type="number" value={repayment.installmentAmount} onChange={(e) => setRepayment((p) => ({ ...p, installmentAmount: e.target.value }))} /></label>
          <label className="form-group"><span>{t('balloonAmount', 'Balloon amount')}</span><input type="number" value={repayment.balloonAmount} onChange={(e) => setRepayment((p) => ({ ...p, balloonAmount: e.target.value }))} /></label>
          <label className="form-group"><span>{t('graceDays', 'Grace days')}</span><input type="number" value={repayment.graceDays} onChange={(e) => setRepayment((p) => ({ ...p, graceDays: e.target.value }))} /></label>
          <label className="form-group"><span>{t('startDate', 'Start date')}</span><input type="date" value={repayment.startDate} onChange={(e) => setRepayment((p) => ({ ...p, startDate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('effectiveFrom', 'Effective from')}</span><input type="date" value={repayment.effectiveFrom} onChange={(e) => setRepayment((p) => ({ ...p, effectiveFrom: e.target.value }))} /></label>
          <label className="form-group" style={{ gridColumn: '1 / -1' }}><span>{t('adjustmentReason', 'Adjustment reason')}</span><input value={repayment.adjustmentReason} onChange={(e) => setRepayment((p) => ({ ...p, adjustmentReason: e.target.value }))} /></label>
        </div>
        <button type="submit" className="login-button" disabled={busy} style={{ width: 'auto', minWidth: 150, marginTop: 12 }}>{t('saveSchedule', 'Save schedule')}</button>
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table className="daily-table">
            <thead><tr><th>#</th><th>{t('dueDate', 'Due date')}</th><th>{t('dueAmount', 'Due')}</th><th>{t('paymentStatus', 'Payment status')}</th></tr></thead>
            <tbody>
              {repaymentPreview.slice(0, 12).map((row) => (
                <tr key={row.installmentNumber}><td>{row.installmentNumber}</td><td>{row.dueDate}</td><td>₹{row.dueAmount}</td><td>{t(row.paymentStatus, { defaultValue: row.paymentStatus })}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        {terms.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>{t('scheduleHistory', 'Schedule history')}</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              {terms.map((term) => <button key={term.id} type="button" className="back-button" onClick={() => listRepaymentInstallments(term.id).then((r) => setInstallments(r.data || []))}>v{term.version} • {term.schedule_type} • {term.status}</button>)}
            </div>
          </div>
        )}
        {installments.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <div className="customer-form-grid" style={{ marginBottom: 10 }}>
              <label className="form-group"><span>{t('adjustFromInstallment', 'Adjust from installment')}</span>
                <select value={adjustment.fromId} onChange={(e) => setAdjustment((p) => ({ ...p, fromId: e.target.value }))}>
                  <option value="">—</option>
                  {installments.map((item) => <option key={item.id} value={item.id}>#{item.installment_number} • {item.due_date}</option>)}
                </select>
              </label>
              <label className="form-group"><span>{t('adjustmentReason', 'Adjustment reason')}</span><input value={adjustment.reason} onChange={(e) => setAdjustment((p) => ({ ...p, reason: e.target.value }))} placeholder={t('adjustmentReason', 'Adjustment reason')} /></label>
            </div>
            <table className="daily-table">
              <thead><tr><th>#</th><th>{t('dueDate', 'Due date')}</th><th>{t('dueAmount', 'Due')}</th><th>{t('paidAmount', 'Paid')}</th><th>{t('paymentStatus', 'Status')}</th><th>{t('actions', 'Actions')}</th></tr></thead>
              <tbody>
                {installments.map((item) => {
                  const edit = installmentEdits[item.id] || {}
                  return (
                    <tr key={item.id}>
                      <td>{item.installment_number}</td>
                      <td><input type="date" value={edit.dueDate ?? item.due_date} onChange={(e) => setInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], dueDate: e.target.value } }))} /></td>
                      <td><input type="number" style={{ width: 100 }} value={edit.dueAmount ?? item.due_amount} onChange={(e) => setInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], dueAmount: e.target.value } }))} /></td>
                      <td><input type="number" style={{ width: 100 }} value={edit.paidAmount ?? item.paid_amount} onChange={(e) => setInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], paidAmount: e.target.value } }))} /></td>
                      <td>
                        <select value={edit.paymentStatus ?? item.payment_status} onChange={(e) => setInstallmentEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], paymentStatus: e.target.value } }))}>
                          {['pending','partial','paid','overdue','waived'].map((status) => <option key={status} value={status}>{t(status, { defaultValue: status })}</option>)}
                        </select>
                      </td>
                      <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="back-button" disabled={busy} onClick={() => saveInstallment(item)}>{t('apply', 'Apply')}</button>
                        <button type="button" className="back-button" disabled={busy} onClick={() => markInstallment(item, 'paid')}>{t('markPaid', 'Paid')}</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </form>

      <div className="daily-manage-section" style={show('penalty')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('penaltyEngine', 'Real-time penalty engine')}</h3>
        <form onSubmit={saveRule} className="customer-form-grid">
          <label className="form-group"><span>{t('ruleName', 'Rule name')}</span><input value={penaltyRule.name} onChange={(e) => setPenaltyRule((p) => ({ ...p, name: e.target.value }))} /></label>
          <label className="form-group"><span>{t('calcType', 'Calculation')}</span><select value={penaltyRule.calcType} onChange={(e) => setPenaltyRule((p) => ({ ...p, calcType: e.target.value }))}><option value="flat">Flat</option><option value="percent_per_day">% per day</option><option value="percent_of_due">% of due</option></select></label>
          <label className="form-group"><span>{t('value', 'Value')}</span><input type="number" value={penaltyRule.value} onChange={(e) => setPenaltyRule((p) => ({ ...p, value: e.target.value }))} /></label>
          <label className="form-group"><span>{t('graceDays', 'Grace days')}</span><input type="number" value={penaltyRule.graceDays} onChange={(e) => setPenaltyRule((p) => ({ ...p, graceDays: e.target.value }))} /></label>
          <label className="form-group"><span>{t('capAmount', 'Cap amount')}</span><input type="number" value={penaltyRule.capAmount} onChange={(e) => setPenaltyRule((p) => ({ ...p, capAmount: e.target.value }))} /></label>
          <button type="submit" className="login-button" disabled={busy} style={{ width: 'auto', minWidth: 130 }}>{t('saveRule', 'Save rule')}</button>
        </form>
        <form onSubmit={accrue} className="customer-form-grid" style={{ marginTop: 12 }}>
          <label className="form-group"><span>{t('penaltyRule', 'Penalty rule')}</span><select value={penaltyAccrual.ruleId} onChange={(e) => setPenaltyAccrual((p) => ({ ...p, ruleId: e.target.value }))}><option value="">—</option>{rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label className="form-group"><span>{t('dueDate', 'Due date')}</span><input type="date" value={penaltyAccrual.dueDate} onChange={(e) => setPenaltyAccrual((p) => ({ ...p, dueDate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('asOfDate', 'As of date')}</span><input type="date" value={penaltyAccrual.asOfDate} onChange={(e) => setPenaltyAccrual((p) => ({ ...p, asOfDate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('dueAmount', 'Due amount')}</span><input type="number" value={penaltyAccrual.baseAmount} onChange={(e) => setPenaltyAccrual((p) => ({ ...p, baseAmount: e.target.value }))} /></label>
          <label className="form-group"><span>{t('daysOverdue', 'Days overdue')}</span><input type="number" value={penaltyAccrual.daysOverdue} onChange={(e) => setPenaltyAccrual((p) => ({ ...p, daysOverdue: e.target.value }))} placeholder={autoDaysOverdue != null ? String(autoDaysOverdue) : ''} /></label>
          <button type="submit" className="login-button" disabled={busy || !penaltyAccrual.ruleId} style={{ width: 'auto', minWidth: 130 }}>{t('accruePenalty', 'Accrue')}</button>
        </form>
        <p style={{ marginTop: 8, color: '#52657a' }}>
          {t('realTimePenalty', 'Real-time penalty')}: <strong>₹{accrualPreview?.penaltyAmount ?? computePenalty(penaltyPreview).penaltyAmount}</strong>
          {autoDaysOverdue != null && penaltyAccrual.daysOverdue === '' ? <span> • {t('daysOverdue', 'Days overdue')}: {autoDaysOverdue}</span> : null}
        </p>
        <div style={{ marginTop: 12, padding: 12, background: '#f8fafc', borderRadius: 10 }}>
          <strong>{t('instantPreview', 'Instant preview')}</strong>
          <div className="customer-form-grid" style={{ marginTop: 8 }}>
            <label className="form-group"><span>{t('calcType', 'Calculation')}</span><select value={penaltyPreview.calcType} onChange={(e) => setPenaltyPreview((p) => ({ ...p, calcType: e.target.value }))}><option value="flat">Flat</option><option value="percent_per_day">% per day</option><option value="percent_of_due">% of due</option></select></label>
            <label className="form-group"><span>{t('value', 'Value')}</span><input type="number" value={penaltyPreview.value} onChange={(e) => setPenaltyPreview((p) => ({ ...p, value: e.target.value }))} /></label>
            <label className="form-group"><span>{t('daysOverdue', 'Days overdue')}</span><input type="number" value={penaltyPreview.daysOverdue} onChange={(e) => setPenaltyPreview((p) => ({ ...p, daysOverdue: e.target.value }))} /></label>
            <label className="form-group"><span>{t('dueAmount', 'Due amount')}</span><input type="number" value={penaltyPreview.baseAmount} onChange={(e) => setPenaltyPreview((p) => ({ ...p, baseAmount: e.target.value }))} /></label>
            <label className="form-group"><span>{t('graceDays', 'Grace days')}</span><input type="number" value={penaltyPreview.graceDays} onChange={(e) => setPenaltyPreview((p) => ({ ...p, graceDays: e.target.value }))} /></label>
            <label className="form-group"><span>{t('capAmount', 'Cap amount')}</span><input type="number" value={penaltyPreview.capAmount} onChange={(e) => setPenaltyPreview((p) => ({ ...p, capAmount: e.target.value }))} /></label>
          </div>
          <p>{t('penaltyAmount', 'Penalty')}: <strong>₹{computePenalty(penaltyPreview).penaltyAmount}</strong></p>
        </div>
        {penalties.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <table className="daily-table">
              <thead><tr><th>#</th><th>{t('dueDate', 'Due date')}</th><th>{t('daysOverdue', 'Days')}</th><th>{t('penaltyAmount', 'Penalty')}</th><th>{t('status', 'Status')}</th><th>{t('actions', 'Actions')}</th></tr></thead>
              <tbody>
                {penalties.map((p) => (
                  <tr key={p.id}><td>{p.id}</td><td>{p.due_date || p.as_of_date}</td><td>{p.days_overdue}</td><td>₹{p.penalty_amount}</td><td>{t(p.status, { defaultValue: p.status })}</td>
                    <td>{p.status === 'accrued' && <button type="button" className="back-button" disabled={busy} onClick={() => waive(p)}>{t('waive', 'Waive')}</button>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="daily-manage-section" style={show('lifecycle')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('endorsementHypothecation', 'Endorsement / Hypothecation')}</h3>
        <div className="customer-form-grid" style={{ marginBottom: 10 }}>
          <label className="form-group"><span>{t('endorsementReference', 'Endorsement / NOC reference')}</span><input value={endorsement.reference} onChange={(e) => setEndorsement((p) => ({ ...p, reference: e.target.value }))} placeholder={t('endorsementReference', 'Endorsement / NOC reference')} /></label>
          <label className="form-group"><span>{t('notes', 'Notes')}</span><input value={endorsement.notes} onChange={(e) => setEndorsement((p) => ({ ...p, notes: e.target.value }))} /></label>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {['Not Determined','Completed','Cleared'].map((s) => (
            <button key={s} type="button" className="back-button" onClick={() => saveEndorsement(s)} disabled={busy || !vehicle?.id}>{t(s, { defaultValue: s })}</button>
          ))}
        </div>
        <p style={{ color: '#52657a' }}>{t('currentEndorsement', 'Current')}: <strong>{vehicle?.endorsement_status || 'Not Determined'}</strong></p>
        {endorsementHistory.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, color: '#52657a' }}>
            {endorsementHistory.map((h) => <li key={h.id}>{t(h.status, { defaultValue: h.status })} • {h.reference ? `#${h.reference} • ` : ''}{h.changed_at ? new Date(h.changed_at).toLocaleString() : ''}{h.notes ? ` • ${h.notes}` : ''}</li>)}
          </ul>
        )}
      </div>

      <div className="daily-manage-section" style={show('lifecycle')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('nocTracking', 'NOC (No Objection Certificate)')}</h3>
        <p style={{ marginTop: 0, color: '#52657a' }}>{t('nocTrackingHelp', 'Track NOC generation/status once endorsement/hypothecation is cleared.')}</p>
        <div className="customer-form-grid" style={{ marginBottom: 10 }}>
          <label className="form-group"><span>{t('nocReason', 'Reason / notes')}</span><input value={nocForm.reason} onChange={(e) => setNocForm({ reason: e.target.value })} placeholder={t('nocReasonPlaceholder', 'Loan cleared / hypothecation removed')} /></label>
          <div className="form-group" style={{ alignSelf: 'end' }}>
            <button type="button" className="login-button" disabled={busy || !vehicle?.id} onClick={createNoc} style={{ width: 'auto', minWidth: 160 }}>{t('createNocRequest', 'Create NOC request')}</button>
          </div>
        </div>
        {nocRequests.length === 0 ? <p style={{ color: '#52657a' }}>{t('noNocRequests', 'No NOC requests yet.')}</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="daily-table">
              <thead><tr><th>#</th><th>{t('status', 'Status')}</th><th>{t('requestedOn', 'Requested')}</th><th>{t('generatedOn', 'Generated')}</th><th>{t('issuedOn', 'Issued')}</th><th>{t('actions', 'Actions')}</th></tr></thead>
              <tbody>
                {nocRequests.map((req) => {
                  const actions = ['approved', 'generated', 'issued', 'closed', 'rejected'].filter((s) => canTransitionNoc(req.status, s))
                  return (
                    <tr key={req.id}>
                      <td>{req.id}</td>
                      <td>{t(req.status, { defaultValue: req.status })}{req.document_ref ? <div style={{ color: '#52657a', fontSize: 12 }}>{req.document_ref}</div> : null}</td>
                      <td>{req.requested_on || '—'}</td>
                      <td>{req.generated_at ? new Date(req.generated_at).toLocaleDateString() : '—'}</td>
                      <td>{req.issued_at ? new Date(req.issued_at).toLocaleDateString() : '—'}</td>
                      <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {actions.map((a) => <button key={a} type="button" className="back-button" disabled={busy} onClick={() => moveNoc(req, a)}>{t(`noc_${a}`, { defaultValue: a })}</button>)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {vehicle?.endorsement_status === 'Cleared' && <p style={{ marginTop: 10, color: '#351078' }}>{t('nocClearedHint', 'Endorsement is cleared — you can generate/issue NOC.')}</p>}
      </div>

      <div className="daily-manage-section" style={show('lifecycle')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('recoveryCease', 'Asset recovery / Cease (vehicle seizure)')}</h3>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('recoveryReason', 'Reason')}</span><input value={recovery.reason} onChange={(e) => setRecovery((p) => ({ ...p, reason: e.target.value }))} placeholder="Overdue / fraud / repossession" /></label>
          <label className="form-group">
            <span>{t('assignAgent', 'Assign agent')}</span>
            <select value={recovery.assignedAgentId} onChange={(e) => setRecovery((p) => ({ ...p, assignedAgentId: e.target.value }))}>
              <option value="">{t('unassigned', 'Unassigned')}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={String(agent.id)}>
                  {(agent.agent_id || `#${agent.id}`) + (agent.full_name ? ` • ${agent.full_name}` : '')}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="back-button" onClick={createCase} disabled={busy || !vehicle?.id}>{t('createRecoveryCase', 'Create case')}</button>
          <label className="form-group"><span>{t('recoveryCase', 'Recovery case')}</span><select value={selectedCaseId} onChange={(e) => { setSelectedCaseId(e.target.value); const links = listCeasePenaltyLinks(e.target.value); links.then((r) => setCeaseLinks(r.data || [])) }}><option value="">—</option>{recoveryCases.map((c) => { const agentLabel = c.assigned_agent?.full_name || c.assigned_agent?.agent_id || ''; return <option key={c.id} value={c.id}>#{c.id} • {t(c.status, { defaultValue: c.status })}{agentLabel ? ` • ${agentLabel}` : ''}</option> })}</select></label>
          <label className="form-group"><span>{t('ceaseStatus', 'Cease status')}</span><select value={recovery.ceaseStatus} onChange={(e) => setRecovery((p) => ({ ...p, ceaseStatus: e.target.value }))}>{['not_ceased','notice_issued','ceased','released'].map((s) => <option key={s} value={s}>{t(s, { defaultValue: s })}</option>)}</select></label>
          <label className="form-group"><span>{t('ceasedOn', 'Ceased on')}</span><input type="date" value={recovery.ceasedOn} onChange={(e) => setRecovery((p) => ({ ...p, ceasedOn: e.target.value }))} /></label>
          <label className="form-group"><span>{t('ceaseReference', 'Cease reference')}</span><input value={recovery.ceaseReference} onChange={(e) => setRecovery((p) => ({ ...p, ceaseReference: e.target.value }))} /></label>
          <label className="form-group"><span>{t('notes', 'Notes')}</span><input value={recovery.notes} onChange={(e) => setRecovery((p) => ({ ...p, notes: e.target.value }))} /></label>
          <label className="form-group"><span>{t('penaltyRecord', 'Penalty record')}</span><select value={recovery.penaltyId} onChange={(e) => setRecovery((p) => ({ ...p, penaltyId: e.target.value }))}><option value="">—</option>{penalties.map((p) => <option key={p.id} value={p.id}>#{p.id} • ₹{p.penalty_amount} • {p.due_date || p.as_of_date}</option>)}</select></label>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button type="button" className="login-button" style={{ width: 'auto', minWidth: 140 }} onClick={updateCease} disabled={busy || !selectedCaseId}>{t('updateCease', 'Update cease')}</button>
          <button type="button" className="back-button" onClick={linkPenalty} disabled={busy || !selectedCaseId || !recovery.penaltyId}>{t('linkPenalty', 'Link penalty')}</button>
          <button type="button" className="back-button" onClick={saveCaseAssignment} disabled={busy || !selectedCaseId}>{t('saveCaseAssignment', 'Save assignment')}</button>
        </div>
        {selectedCase && <p style={{ color: '#52657a' }}>{t('caseCeaseStatus', 'Case cease status')}: <strong>{t(selectedCase.cease_status, { defaultValue: selectedCase.cease_status })}</strong>{selectedCase.ceased_on ? ` • ${selectedCase.ceased_on}` : ''}{selectedCase.cease_reference ? ` • ${selectedCase.cease_reference}` : ''}{` • ${t('assignedAgent', 'Assigned agent')}: `}<strong>{selectedCase.assigned_agent?.full_name || selectedCase.assigned_agent?.agent_id || t('unassigned', 'Unassigned')}</strong></p>}
        {ceaseLinks.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, color: '#52657a' }}>
            {ceaseLinks.map((l) => <li key={l.id}>#{l.penalty_ledger_id} • ₹{l.auto_penalty_ledger?.penalty_amount || 0} • {l.auto_penalty_ledger?.status || ''}</li>)}
          </ul>
        )}
      </div>

      <form className="daily-manage-section" onSubmit={saveInsurance} style={show('insurance')}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('insuranceTracking', 'Insurance tracking')}</h3>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('policyNumber', 'Policy number')}</span><input value={insuranceForm.policyNumber} onChange={(e) => setInsuranceForm((p) => ({ ...p, policyNumber: e.target.value }))} placeholder="Policy no." /></label>
          <label className="form-group"><span>{t('insurer', 'Insurer')}</span><input value={insuranceForm.providerName} onChange={(e) => setInsuranceForm((p) => ({ ...p, providerName: e.target.value }))} placeholder="Insurer / provider" /></label>
          <label className="form-group"><span>{t('policyType', 'Policy type')}</span><input value={insuranceForm.policyType} onChange={(e) => setInsuranceForm((p) => ({ ...p, policyType: e.target.value }))} placeholder="comprehensive" /></label>
          <label className="form-group"><span>{t('premiumAmount', 'Premium amount')}</span><input type="number" value={insuranceForm.premiumAmount} onChange={(e) => setInsuranceForm((p) => ({ ...p, premiumAmount: e.target.value }))} /></label>
          <label className="form-group"><span>{t('startDate', 'Start date')}</span><input type="date" value={insuranceForm.startDate} onChange={(e) => setInsuranceForm((p) => ({ ...p, startDate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('expiryDate', 'Expiry date')}</span><input type="date" value={insuranceForm.expiryDate} onChange={(e) => setInsuranceForm((p) => ({ ...p, expiryDate: e.target.value }))} /></label>
          <label className="form-group"><span>{t('status', 'Status')}</span>
            <select value={insuranceForm.status} onChange={(e) => setInsuranceForm((p) => ({ ...p, status: e.target.value }))}>
              {['active','expired','cancelled'].map((s) => <option key={s} value={s}>{t(s, { defaultValue: s })}</option>)}
            </select>
          </label>
          <label className="form-group"><span>{t('notes', 'Notes')}</span><input value={insuranceForm.notes} onChange={(e) => setInsuranceForm((p) => ({ ...p, notes: e.target.value }))} /></label>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button type="submit" className="login-button" disabled={busy || !vehicle?.id} style={{ width: 'auto', minWidth: 150 }}>{insuranceForm.id ? t('updatePolicy', 'Update policy') : t('savePolicy', 'Save policy')}</button>
          {insuranceForm.id && <button type="button" className="back-button" onClick={() => setInsuranceForm({ id: '', providerName: '', policyNumber: '', policyType: 'comprehensive', premiumAmount: '', startDate: '', expiryDate: '', status: 'active', notes: '' })}>{t('cancel', 'Cancel')}</button>}
        </div>
        {insurancePolicies.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <table className="daily-table">
              <thead><tr><th>{t('policyNumber', 'Policy')}</th><th>{t('insurer', 'Insurer')}</th><th>{t('expiryDate', 'Expiry')}</th><th>{t('status', 'Status')}</th><th>{t('renewalAlert', 'Renewal alert')}</th><th>{t('actions', 'Actions')}</th></tr></thead>
              <tbody>
                {insurancePolicies.map((p) => {
                  const alert = renewalAlertStatus(p)
                  return (
                    <tr key={p.id}>
                      <td>{p.policy_number}</td>
                      <td>{p.provider_name || '-'}</td>
                      <td>{p.expiry_date || '-'}</td>
                      <td>{t(p.status, { defaultValue: p.status })}</td>
                      <td><span style={{ color: alert.tone, fontWeight: 600 }}>{alert.label}</span></td>
                      <td><button type="button" className="back-button" onClick={() => editInsurance(p)}>{t('edit', 'Edit')}</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </form>
    </div>
  )
}

export default AutoFinanceCompliance
