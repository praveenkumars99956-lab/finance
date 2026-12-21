import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { notify } from '../../utils/notify'
import { supabase } from '../../services/supabase'
import { calculateLtv, createAutoVehicle, isAutoFinanceEnabled, isAutoFinanceSchemaMissingError, listAutoVehicles, setAutoFinanceEnabled } from '../../services/autoFinance'
import AutoFinanceCompliance from '../../components/autoFinance/AutoFinanceCompliance'

const EMPTY_FORM = {
  vin: '', engineNumber: '', registrationNumber: '', make: '', model: '', manufactureYear: '', vehicleType: '', fuelType: '',
  assetStatus: 'acquired', acquisitionCost: '', acquiredOn: '', notes: ''
}

function AutoFinance() {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const [sessionChecked, setSessionChecked] = useState(false)
  const [enabled, setEnabled] = useState(null)
  const [flagMeta, setFlagMeta] = useState({ settingsId: null, workspaceId: null })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [flagSaving, setFlagSaving] = useState(false)
  const [schemaMissing, setSchemaMissing] = useState(false)
  const [vehicles, setVehicles] = useState([])
  const [form, setForm] = useState(EMPTY_FORM)
  const [selectedVehicleId, setSelectedVehicleId] = useState('')
  const [ltvInput, setLtvInput] = useState({ vehicleValue: '', loanAmount: '', downPayment: '' })

  const ltv = useMemo(() => calculateLtv(ltvInput), [ltvInput])

  const load = async () => {
    setLoading(true)
    setSchemaMissing(false)
    const flag = await isAutoFinanceEnabled()
    setEnabled(flag.enabled)
    setFlagMeta({ settingsId: flag.settingsId || null, workspaceId: flag.workspaceId || null })
    const { data, error } = await listAutoVehicles()
    if (error) {
      console.error('AUTO FINANCE LOAD ERROR:', error)
      if (isAutoFinanceSchemaMissingError(error)) {
        setSchemaMissing(true)
      } else {
        notify(error.message || 'Failed to load auto finance vehicles')
      }
      setVehicles([])
    } else {
      setVehicles(data || [])
      setSelectedVehicleId((current) => current || data?.[0]?.id || '')
    }
    setLoading(false)
  }

  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      if (!data?.session) {
        navigate('/', { replace: true })
        return
      }
      setSessionChecked(true)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) navigate('/', { replace: true })
    })
    return () => {
      active = false
      subscription?.unsubscribe()
    }
  }, [navigate])

  useEffect(() => {
    if (sessionChecked) load()
  }, [sessionChecked])

  const onChange = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))
  const onLtvChange = (key) => (e) => setLtvInput((prev) => ({ ...prev, [key]: e.target.value }))

  const toggleEnabled = async () => {
    if (flagSaving) return
    const next = !enabled
    setFlagSaving(true)
    const { error } = await setAutoFinanceEnabled(next, flagMeta)
    setFlagSaving(false)
    if (error) {
      notify(error.message || t('settingsSaveFailed', { message: 'Unable to update feature flag' }))
      return
    }
    setEnabled(next)
    notify(next ? t('autoFinanceEnabledNow', 'Auto Finance enabled.') : t('autoFinanceDisabledNow', 'Auto Finance disabled.'))
    load()
  }

  const submit = async (e) => {
    e.preventDefault()
    if (saving) return
    if (!String(form.vin || form.registrationNumber).trim()) {
      notify(t('autoFinanceVinOrRegRequired', 'Enter VIN or registration number.'))
      return
    }
    setSaving(true)
    const { error } = await createAutoVehicle(form)
    setSaving(false)
    if (error) {
      console.error('AUTO VEHICLE CREATE ERROR:', error)
      notify(error.message || t('autoFinanceSaveFailed', 'Unable to save vehicle.'))
      return
    }
    notify(t('autoFinanceVehicleSaved', 'Vehicle saved.'))
    setForm(EMPTY_FORM)
    load()
  }

  return (
    <div className="customer-profile-page">
      <div className="customer-profile-header">
        <div>
          <p>{t('appName')}</p>
          <h1>{t('autoFinance', 'Auto Finance')}</h1>
          <span>{t('autoFinanceSubtitle', 'Vehicle-backed lending lifecycle: asset, hypothecation, LTV, depreciation, penalties, NOC, insurance alerts, and recovery.')}</span>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className={`status-badge ${enabled ? 'active' : 'inactive'}`}>{enabled ? t('active', 'Active') : t('featureFlagOff', 'Feature flag off')}</span>
          <button className="back-button" onClick={() => navigate('/admin')}>← {t('back')}</button>
        </div>
      </div>

      {schemaMissing && (
        <div className="daily-manage-section" style={{ borderLeft: '4px solid #dc2626' }}>
          <strong>{t('autoFinanceSetupRequired', 'Auto Finance database setup required')}</strong>
          <p style={{ margin: '6px 0 0', color: '#52657a' }}>
            {t('autoFinanceSetupHelp', 'Apply migration `supabase/migrations/20261217120000_add_auto_finance_module_foundation.sql` in Supabase SQL Editor, then refresh. This migration is additive and does not change existing loan data.')}
          </p>
        </div>
      )}

      {enabled === false && !schemaMissing && (
        <div className="daily-manage-section" style={{ borderLeft: '4px solid #d97706', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div>
            <strong>{t('autoFinanceFlagTitle', 'Module is installed but disabled')}</strong>
            <p style={{ margin: '6px 0 0', color: '#52657a' }}>{t('autoFinanceFlagHelp', 'Enable Auto Finance for this workspace from here or from Settings. Existing loan flows are unaffected.')}</p>
          </div>
          <button type="button" className="login-button" disabled={flagSaving} onClick={toggleEnabled} style={{ width: 'auto', minWidth: 140 }}>
            {flagSaving ? t('saving', 'Saving...') : t('enableAutoFinance', 'Enable module')}
          </button>
        </div>
      )}

      {enabled === true && !schemaMissing && (
        <div className="daily-manage-section" style={{ borderLeft: '4px solid #351078', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <strong>{t('autoFinanceFlagEnabledTitle', 'Auto Finance module is enabled')}</strong>
            <p style={{ margin: '6px 0 0', color: '#52657a' }}>{t('autoFinanceFlagEnabledHelp', 'You can disable it anytime from here or from Settings.')}</p>
          </div>
          <button type="button" className="back-button" disabled={flagSaving} onClick={toggleEnabled}>
            {flagSaving ? t('saving', 'Saving...') : t('disableAutoFinance', 'Disable module')}
          </button>
        </div>
      )}

      <div className="daily-manage-section" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0, marginBottom: 12 }}>{t('autoFinanceAddVehicle', 'Add vehicle asset')}</h3>
        <form onSubmit={submit}>
          <div className="customer-form-grid">
            <label className="form-group"><span>{t('vin', 'VIN')}</span><input value={form.vin} onChange={onChange('vin')} placeholder="VIN" /></label>
            <label className="form-group"><span>{t('engineNumber', 'Engine No. / Details')}</span><input value={form.engineNumber} onChange={onChange('engineNumber')} placeholder={t('engineNumberPlaceholder', 'Engine number / details')} /></label>
            <label className="form-group"><span>{t('registrationNumber', 'Registration No.')}</span><input value={form.registrationNumber} onChange={onChange('registrationNumber')} placeholder="KA-01-AB-1234" /></label>
            <label className="form-group"><span>{t('make', 'Make')}</span><input value={form.make} onChange={onChange('make')} placeholder={t('make', 'Make')} /></label>
            <label className="form-group"><span>{t('model', 'Model')}</span><input value={form.model} onChange={onChange('model')} placeholder={t('model', 'Model')} /></label>
            <label className="form-group"><span>{t('manufactureYear', 'Year')}</span><input type="number" value={form.manufactureYear} onChange={onChange('manufactureYear')} placeholder="2024" /></label>
            <label className="form-group"><span>{t('assetStatus', 'Asset status')}</span>
              <select value={form.assetStatus} onChange={onChange('assetStatus')}>
                {['acquired','financed','active','delinquent','recovered','sold','closed'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="form-group"><span>{t('vehicleType', 'Vehicle type')}</span><input value={form.vehicleType} onChange={onChange('vehicleType')} placeholder={t('vehicleType', 'Vehicle type')} /></label>
            <label className="form-group"><span>{t('fuelType', 'Fuel type')}</span><input value={form.fuelType} onChange={onChange('fuelType')} placeholder={t('fuelType', 'Fuel type')} /></label>
            <label className="form-group"><span>{t('acquisitionCost', 'Acquisition cost')}</span><input type="number" value={form.acquisitionCost} onChange={onChange('acquisitionCost')} placeholder="0" /></label>
            <label className="form-group"><span>{t('acquiredOn', 'Acquired on')}</span><input type="date" value={form.acquiredOn} onChange={onChange('acquiredOn')} /></label>
            <label className="form-group" style={{ gridColumn: '1 / -1' }}><span>{t('notes', 'Notes')}</span><textarea value={form.notes} onChange={onChange('notes')} rows={2} placeholder={t('notes', 'Notes')} /></label>
          </div>
          <div style={{ marginTop: 14 }}>
            <button type="submit" className="login-button" disabled={saving} style={{ width: 'auto', minWidth: 160 }}>{saving ? t('saving', 'Saving...') : t('saveVehicle', 'Save vehicle')}</button>
          </div>
        </form>
      </div>

      <div className="daily-manage-section" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0, marginBottom: 8 }}>{t('ltvCalculator', 'LTV calculator')}</h3>
        <p style={{ color: '#52657a', marginTop: 0, marginBottom: 12 }}>{t('ltvCalculatorHelp', 'Preview LTV before creating an evaluation record. Evaluations are stored as immutable history.')}</p>
        <div className="customer-form-grid">
          <label className="form-group"><span>{t('vehicleValue', 'Vehicle value')}</span><input type="number" value={ltvInput.vehicleValue} onChange={onLtvChange('vehicleValue')} placeholder="0" /></label>
          <label className="form-group"><span>{t('loanAmount', 'Loan amount')}</span><input type="number" value={ltvInput.loanAmount} onChange={onLtvChange('loanAmount')} placeholder="0" /></label>
          <label className="form-group"><span>{t('downPayment', 'Down payment')}</span><input type="number" value={ltvInput.downPayment} onChange={onLtvChange('downPayment')} placeholder="0" /></label>
        </div>
        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginTop: 14, padding: '12px 14px', background: '#f8fafc', borderRadius: 10 }}>
          <div><div style={{ color: '#52657a', fontSize: 12, marginBottom: 4 }}>{t('financedAmount', 'Financed')}</div><strong>{ltv.financedAmount}</strong></div>
          <div><div style={{ color: '#52657a', fontSize: 12, marginBottom: 4 }}>{t('ltvRatio', 'LTV %')}</div><strong>{ltv.ltvRatio}%</strong></div>
          <div><div style={{ color: '#52657a', fontSize: 12, marginBottom: 4 }}>{t('riskBand', 'Risk band')}</div><strong style={{ textTransform: 'capitalize' }}>{ltv.riskBand}</strong></div>
        </div>
      </div>

      <div className="daily-manage-section" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0, marginBottom: 10 }}>{t('workflowCoverage', 'Workflow coverage (foundation)')}</h3>
        <ul style={{ margin: 0, paddingLeft: 18, color: '#52657a', lineHeight: 1.7 }}>
          <li>{t('autoFinanceWfNoc', 'NOC: draft/requested/approved/generated/issued (audited transitions)')}</li>
          <li>{t('autoFinanceWfInsurance', 'Insurance: policy expiry tracking + alert records (scheduler-ready)')}</li>
          <li>{t('autoFinanceWfRecovery', 'Recovery: case + event trail with agent assignment support')}</li>
        </ul>
      </div>

      <div className="daily-manage-section">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>{t('vehicleAssets', 'Vehicle assets')}</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <label className="form-group" style={{ margin: 0, minWidth: 240 }}>
              <span>{t('selectVehicle', 'Select vehicle for compliance')}</span>
              <select value={selectedVehicleId} onChange={(e) => setSelectedVehicleId(e.target.value)}>
                <option value="">—</option>
                {vehicles.map((v) => <option key={v.id} value={v.id}>{[v.make, v.model, v.registration_number || v.vin].filter(Boolean).join(' • ')}</option>)}
              </select>
            </label>
            <button type="button" className="back-button" onClick={load} disabled={loading}>{t('refresh', 'Refresh')}</button>
          </div>
        </div>
        {loading ? <p>{t('loading')}</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="daily-table">
              <thead>
                <tr>
                  <th>{t('vehicle', 'Vehicle')}</th>
                  <th>{t('vin', 'VIN')}</th>
                  <th>{t('registrationNumber', 'Registration')}</th>
                  <th>{t('status', 'Status')}</th>
                  <th>{t('acquiredOn', 'Acquired')}</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.length === 0 ? (
                  <tr><td colSpan={5} style={{ color: '#52657a', padding: 16 }}>{t('noVehiclesYet', 'No vehicles yet.')}</td></tr>
                ) : vehicles.map((v) => (
                  <tr key={v.id} onClick={() => setSelectedVehicleId(v.id)} style={{ cursor: 'pointer', background: selectedVehicleId === v.id ? '#f3effb' : undefined }}>
                    <td>{[v.make, v.model, v.manufactureYear].filter(Boolean).join(' ') || '—'}</td>
                    <td>{v.vin || '—'}</td>
                    <td>{v.registration_number || '—'}</td>
                    <td><span className={`status-badge ${v.asset_status === 'active' || v.asset_status === 'financed' ? 'active' : 'inactive'}`}>{v.asset_status}</span></td>
                    <td>{v.acquired_on || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedVehicleId && (
        <div style={{ marginTop: 16 }}>
          <AutoFinanceCompliance vehicle={vehicles.find((v) => v.id === selectedVehicleId) || { id: selectedVehicleId }} />
        </div>
      )}
    </div>
  )
}

export default AutoFinance
