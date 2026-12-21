import { notify } from '../../utils/notify'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Settings2,
  Building2,
  Coins,
  Percent,
  Clock,
  Save,
  RotateCcw,
  ArrowLeft,
  ShieldCheck,
  Sliders
} from 'lucide-react'
import { supabase } from '../../services/supabase'
import { getCurrentWorkspaceId } from '../../services/workspaces'

function Settings() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()

  const [settingsId, setSettingsId] = useState(null)
  const [workspaceId, setWorkspaceId] = useState(null)
  const [businessName, setBusinessName] = useState('FINANCE')
  const [managementDashboardTitle, setManagementDashboardTitle] = useState('')
  const [loanPortfolioTitle, setLoanPortfolioTitle] = useState('')
  const [currencySymbol, setCurrencySymbol] = useState('₹')
  const [defaultInterestRate, setDefaultInterestRate] = useState('0')
  const [overdueGraceDays, setOverdueGraceDays] = useState('0')
  const [allowPhotoGeotagging, setAllowPhotoGeotagging] = useState(true)
  const [requireGps, setRequireGps] = useState(true)
  const [requireCollectionProof, setRequireCollectionProof] = useState(true)
  const [autoFinanceEnabled, setAutoFinanceEnabled] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    loadSettings()
  }, [])

  async function loadSettings() {
    setLoading(true)

    let currentWorkspaceId
    try {
      currentWorkspaceId = await getCurrentWorkspaceId()
    } catch (error) {
      console.error('Workspace lookup error:', error)
      notify(t('settingsLoadFailed', { message: error.message }))
      setLoading(false)
      return
    }

    const { data, error } = await supabase
      .from('app_settings')
      .select('*')
      .eq('workspace_id', currentWorkspaceId)
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (error) {
      console.error('Settings load error:', error)
      notify(t('settingsLoadFailed', { message: error.message }))
      setLoading(false)
      return
    }

    setWorkspaceId(currentWorkspaceId)
    setUpdatedAt(data?.updated_at || null)

    const localScopedDashboardTitle = currentWorkspaceId ? localStorage.getItem('finance.managementDashboardTitle.' + currentWorkspaceId) : ''
    const localDashboardTitle = localScopedDashboardTitle || localStorage.getItem('finance.managementDashboardTitle') || ''
    const localScopedLoanPortfolioTitle = currentWorkspaceId ? localStorage.getItem('finance.loanPortfolioTitle.' + currentWorkspaceId) : ''
    const localLoanPortfolioTitle = localScopedLoanPortfolioTitle || localStorage.getItem('finance.loanPortfolioTitle') || ''

    if (data) {
      setSettingsId(data.id)
      setBusinessName(data.business_name || 'FINANCE')
      const hasDashboardTitleColumn = Object.prototype.hasOwnProperty.call(data, 'management_dashboard_title')
      setManagementDashboardTitle(hasDashboardTitleColumn ? (data.management_dashboard_title || '') : localDashboardTitle)
      const hasLoanPortfolioTitleColumn = Object.prototype.hasOwnProperty.call(data, 'loan_portfolio_title')
      setLoanPortfolioTitle(hasLoanPortfolioTitleColumn ? (data.loan_portfolio_title || '') : localLoanPortfolioTitle)
      setCurrencySymbol(data.currency_symbol || '₹')
      setDefaultInterestRate(String(data.default_interest_rate ?? 0))
      setOverdueGraceDays(String(data.overdue_grace_days ?? 0))
      setAllowPhotoGeotagging(data.allow_photo_geotagging !== false)
      setRequireGps(Boolean(data.require_gps))
      setRequireCollectionProof(Boolean(data.require_collection_proof))
      const hasAutoFinanceColumn = Object.prototype.hasOwnProperty.call(data, 'auto_finance_enabled')
      setAutoFinanceEnabled(hasAutoFinanceColumn ? Boolean(data.auto_finance_enabled) : false)
    } else {
      setManagementDashboardTitle(localDashboardTitle)
      setLoanPortfolioTitle(localLoanPortfolioTitle)
      setAutoFinanceEnabled(false)
    }

    setLoading(false)
  }

  const saveSettings = async (event) => {
    event.preventDefault()

    if (!workspaceId) {
      notify(t('settingsRecordNotFound'))
      return
    }

    if (!businessName.trim()) {
      notify(t('enterBusinessName'))
      return
    }

    if (!currencySymbol.trim()) {
      notify(t('enterCurrencySymbol'))
      return
    }

    const interestRate = Number(defaultInterestRate)
    const graceDays = Number(overdueGraceDays)

    if (Number.isNaN(interestRate) || interestRate < 0) {
      notify(t('defaultInterestRateCannotBeNegative'))
      return
    }

    if (Number.isNaN(graceDays) || graceDays < 0) {
      notify(t('overdueGraceDaysCannotBeNegative'))
      return
    }

    setSaving(true)

    const values = {
      business_name: businessName.trim(),
      currency_symbol: currencySymbol.trim(),
      default_interest_rate: interestRate,
      overdue_grace_days: Math.floor(graceDays),
      require_gps: requireGps,
      require_collection_proof: requireCollectionProof,
      updated_at: new Date().toISOString()
    }

    const optionalColumns = {
      allow_photo_geotagging: allowPhotoGeotagging,
      management_dashboard_title: managementDashboardTitle.trim() || null,
      loan_portfolio_title: loanPortfolioTitle.trim() || null,
      auto_finance_enabled: autoFinanceEnabled
    }

    let payload = { ...values, ...optionalColumns }
    let geotaggingRequiresMigration = false
    let dashboardTitleRequiresMigration = false
    let loanPortfolioTitleRequiresMigration = false
    let autoFinanceRequiresMigration = false
    let error = null

    for (let attempt = 0; attempt < 3; attempt += 1) {
      let result
      if (settingsId) {
        result = await supabase
          .from('app_settings')
          .update(payload)
          .eq('id', settingsId)
          .eq('workspace_id', workspaceId)
      } else {
        result = await supabase
          .from('app_settings')
          .insert({ ...payload, workspace_id: workspaceId })
          .select('id')
          .single()
        if (!result.error && result.data?.id) {
          setSettingsId(result.data.id)
        }
      }

      error = result.error
      if (!error) break

      const message = String(error.message || '')
      let removed = false

      if (message.includes('allow_photo_geotagging') && 'allow_photo_geotagging' in payload) {
        geotaggingRequiresMigration = true
        delete payload.allow_photo_geotagging
        removed = true
      }

      if (message.includes('management_dashboard_title') && 'management_dashboard_title' in payload) {
        dashboardTitleRequiresMigration = true
        delete payload.management_dashboard_title
        removed = true
      }

      if (message.includes('loan_portfolio_title') && 'loan_portfolio_title' in payload) {
        loanPortfolioTitleRequiresMigration = true
        delete payload.loan_portfolio_title
        removed = true
      }

      if (message.includes('auto_finance_enabled') && 'auto_finance_enabled' in payload) {
        autoFinanceRequiresMigration = true
        delete payload.auto_finance_enabled
        removed = true
      }

      if (!removed) break
    }

    if (error) {
      console.error('Settings update error:', error)
      notify(t('settingsSaveFailed', { message: error.message }))
      setSaving(false)
      return
    }

    const savedTitle = managementDashboardTitle.trim()
    const savedLoanPortfolioTitle = loanPortfolioTitle.trim()
    try {
      if (workspaceId) localStorage.setItem('finance.lastWorkspaceId', workspaceId)
      const scopedKey = workspaceId ? 'finance.managementDashboardTitle.' + workspaceId : null
      if (savedTitle) {
        localStorage.setItem('finance.managementDashboardTitle', savedTitle)
        if (scopedKey) localStorage.setItem(scopedKey, savedTitle)
      } else {
        localStorage.removeItem('finance.managementDashboardTitle')
        if (scopedKey) localStorage.removeItem(scopedKey)
      }
      const scopedPortfolioKey = workspaceId ? 'finance.loanPortfolioTitle.' + workspaceId : null
      if (savedLoanPortfolioTitle) {
        localStorage.setItem('finance.loanPortfolioTitle', savedLoanPortfolioTitle)
        if (scopedPortfolioKey) localStorage.setItem(scopedPortfolioKey, savedLoanPortfolioTitle)
      } else {
        localStorage.removeItem('finance.loanPortfolioTitle')
        if (scopedPortfolioKey) localStorage.removeItem(scopedPortfolioKey)
      }
    } catch {
      // Ignore localStorage persistence errors.
    }

    const missingColumns = [
      geotaggingRequiresMigration ? 'allow_photo_geotagging' : null,
      dashboardTitleRequiresMigration ? 'management_dashboard_title' : null,
      loanPortfolioTitleRequiresMigration ? 'loan_portfolio_title' : null,
      autoFinanceRequiresMigration ? 'auto_finance_enabled' : null
    ].filter(Boolean)
    notify(
      missingColumns.length > 0
        ? t('settingsSavedWithMigrationWarning', 'Saved locally. Database migration needed for: {{columns}}. Run the SQL migration, then save again.', { columns: missingColumns.join(', ') })
        : t('settingsSavedSuccessfully')
    )
    await loadSettings()
    setSaving(false)
  }

  const formatTimestamp = (value) => {
    if (!value) return t('notAvailable')

    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return t('notAvailable')

    return date.toLocaleString(i18n.resolvedLanguage || i18n.language || 'en')
  }

  const resetToDefaults = () => {
    setBusinessName('FINANCE')
    setCurrencySymbol('₹')
    setDefaultInterestRate('0')
    setOverdueGraceDays('0')
    setAllowPhotoGeotagging(true)
    setRequireGps(true)
    setRequireCollectionProof(true)
    setAutoFinanceEnabled(false)
    notify(t('settingsResetNotice'))
  }

  if (loading) {
    return (
      <div className="settings-page">
        <div className="modern-card p-12 text-center text-secondary">
          <Clock className="animate-spin mx-auto mb-3 text-primary" size={28} />
          <p>{t('loadingSettings')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page">
      <button
        type="button"
        className="modern-back-link"
        onClick={() => navigate('/admin')}
      >
        <ArrowLeft size={16} />
        <span>{t('adminDashboard')}</span>
      </button>

      <div className="modern-manage-hero">
        <div className="modern-manage-title-wrap">
          <span className="modern-loan-category-tag">
            <Sliders size={14} />
            {t('appName')}
          </span>
          <h1 className="modern-manage-heading">{t('settings')}</h1>
          <p className="text-sm text-secondary">{t('settingsDescription')}</p>
        </div>
      </div>

      <form onSubmit={saveSettings} className="settings-card">
        {/* Business & Currency */}
        <div className="settings-group">
          <div className="settings-group-title">
            <Building2 size={18} className="text-primary" />
            <span>{t('generalSettings')}</span>
          </div>

          <div className="modern-form-row">
            <div className="modern-field">
              <label htmlFor="businessName">
                {t('businessName')} *
              </label>
              <span className="text-sm text-secondary">
                {t('businessNameHint')}
              </span>
              <input
                id="businessName"
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                required
              />
            </div>

            <div className="modern-field">
              <label htmlFor="currencySymbol">
                {t('currencySymbol')} *
              </label>
              <span className="text-sm text-secondary">
                {t('currencySymbolHint')}
              </span>
              <input
                id="currencySymbol"
                type="text"
                value={currencySymbol}
                onChange={(e) => setCurrencySymbol(e.target.value)}
                maxLength={5}
                required
              />
            </div>
          </div>

          <div className="modern-form-row">
            <div className="modern-field">
              <label htmlFor="managementDashboardTitle">
                {t('managementDashboardTitle', 'Admin Dashboard Title')}
              </label>
              <span className="text-sm text-secondary">
                {t('managementDashboardTitleHint', 'Shown as the main title on the Admin Dashboard. Leave empty to use the default.')}
              </span>
              <input
                id="managementDashboardTitle"
                type="text"
                value={managementDashboardTitle}
                onChange={(e) => setManagementDashboardTitle(e.target.value)}
                placeholder={t('managementDashboard', 'Management & Liquidity Matrix')}
              />
            </div>
            <div className="modern-field">
              <label htmlFor="loanPortfolioTitle">
                {t('loanPortfolioTitle', 'Loan Portfolio Title')}
              </label>
              <span className="text-sm text-secondary">
                {t('loanPortfolioTitleHint', 'Shown as the main title on the Loan Portfolio page. Leave empty to use the default.')}
              </span>
              <input
                id="loanPortfolioTitle"
                type="text"
                value={loanPortfolioTitle}
                onChange={(e) => setLoanPortfolioTitle(e.target.value)}
                placeholder={t('loanPortfolio', 'Loan Portfolio')}
              />
            </div>
          </div>

          <div className="modern-form-row">
            <div className="modern-field">
              <label htmlFor="defaultInterestRate">
                {t('defaultInterestRate')} (%)
              </label>
              <span className="text-sm text-secondary">
                {t('defaultInterestRateHint')}
              </span>
              <input
                id="defaultInterestRate"
                type="number"
                min="0"
                step="0.01"
                value={defaultInterestRate}
                onChange={(e) => setDefaultInterestRate(e.target.value)}
              />
            </div>

            <div className="modern-field">
              <label htmlFor="overdueGraceDays">
                {t('overdueGraceDays')}
              </label>
              <span className="text-sm text-secondary">
                {t('overdueGraceDaysHint')}
              </span>
              <input
                id="overdueGraceDays"
                type="number"
                min="0"
                step="1"
                value={overdueGraceDays}
                onChange={(e) => setOverdueGraceDays(e.target.value)}
              />
            </div>
          </div>
        </div>

        {/* Loan Creation Verification Settings */}
        <div className="settings-group">
          <div className="settings-group-title">
            <ShieldCheck size={18} className="text-primary" />
            <span>{t('loanCreationRequirements')}</span>
          </div>

          <div className="settings-toggle-row">
            <div className="settings-toggle-label">
              <span className="settings-toggle-title">{t('allowPhotoGeotagging')}</span>
              <span className="settings-toggle-desc">{t('allowPhotoGeotaggingDescription')}</span>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={allowPhotoGeotagging}
                onChange={(e) => setAllowPhotoGeotagging(e.target.checked)}
                className="w-5 h-5 accent-blue-600 rounded"
              />
            </label>
          </div>

          <div className="settings-toggle-row">
            <div className="settings-toggle-label">
              <span className="settings-toggle-title">{t('requireGpsDuringLoanCreation')}</span>
              <span className="settings-toggle-desc">{t('loanCreationGpsDescription')}</span>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={requireGps}
                onChange={(e) => setRequireGps(e.target.checked)}
                className="w-5 h-5 accent-blue-600 rounded"
              />
            </label>
          </div>

          <div className="settings-toggle-row">
            <div className="settings-toggle-label">
              <span className="settings-toggle-title">{t('requireProofDuringLoanCreation')}</span>
              <span className="settings-toggle-desc">{t('loanCreationProofDescription')}</span>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={requireCollectionProof}
                onChange={(e) => setRequireCollectionProof(e.target.checked)}
                className="w-5 h-5 accent-blue-600 rounded"
              />
            </label>
          </div>
        </div>

        <div className="settings-group">
          <div className="settings-group-title">
            <ShieldCheck size={18} className="text-primary" />
            <span>{t('modules', 'Modules')}</span>
          </div>
          <div className="settings-toggle-row">
            <div className="settings-toggle-label">
              <span className="settings-toggle-title">{t('autoFinanceModule', 'Auto Finance module')}</span>
              <span className="settings-toggle-desc">{t('autoFinanceModuleDescription', 'Enable the vehicle Auto Finance workspace (asset/KYC/repayment/penalty/recovery workflows).')}</span>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={autoFinanceEnabled}
                onChange={(e) => setAutoFinanceEnabled(e.target.checked)}
                className="w-5 h-5 accent-blue-600 rounded"
              />
            </label>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="modern-btn-secondary"
            onClick={resetToDefaults}
            disabled={saving}
          >
            <RotateCcw size={16} />
            <span>{t('resetToDefaults')}</span>
          </button>

          <button
            type="submit"
            className="modern-btn-primary"
            disabled={saving}
          >
            <Save size={16} />
            <span>{saving ? t('saving') : t('saveSettings')}</span>
          </button>
        </div>
      </form>

      {/* Configuration Summary Card */}
      <div className="modern-card">
        <div className="modern-card-header">
          <div className="modern-card-title">
            <Sliders size={18} className="text-primary" />
            <span>{t('currentConfiguration')}</span>
          </div>
        </div>

        <div className="modern-info-grid">
          <div className="modern-info-item">
            <span className="modern-info-label">{t('business')}</span>
            <span className="modern-info-val">{businessName}</span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('currency')}</span>
            <span className="modern-info-val">{currencySymbol}</span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('defaultInterest')}</span>
            <span className="modern-info-val">{defaultInterestRate}%</span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('overdueGracePeriod')}</span>
            <span className="modern-info-val">
              {t('dayCount', {
                count: overdueGraceDays,
                unit: t(Number(overdueGraceDays) === 1 ? 'day' : 'days')
              })}
            </span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('allowPhotoGeotagging')}</span>
            <span className="modern-info-val">
              {allowPhotoGeotagging ? t('yes') : t('no')}
            </span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('gpsRequiredForCreation')}</span>
            <span className="modern-info-val">{requireGps ? t('yes') : t('no')}</span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('proofRequiredForCreation')}</span>
            <span className="modern-info-val">{requireCollectionProof ? t('yes') : t('no')}</span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('autoFinanceModule', 'Auto Finance module')}</span>
            <span className="modern-info-val">{autoFinanceEnabled ? t('enabled', 'Enabled') : t('disabled', 'Disabled')}</span>
          </div>
        </div>
      </div>

      {/* Workspace Information Card */}
      <div className="modern-card">
        <div className="modern-card-header">
          <div className="modern-card-title">
            <Building2 size={18} className="text-primary" />
            <span>{t('workspaceInformation')}</span>
          </div>
        </div>

        <div className="modern-info-grid">
          <div className="modern-info-item">
            <span className="modern-info-label">{t('workspaceId')}</span>
            <span
              className="modern-info-val"
              title={workspaceId || t('notAvailable')}
              style={{ wordBreak: 'break-all', fontSize: 13 }}
            >
              {workspaceId || t('notAvailable')}
            </span>
          </div>
          <div className="modern-info-item">
            <span className="modern-info-label">{t('lastUpdated')}</span>
            <span className="modern-info-val">
              {formatTimestamp(updatedAt)}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

export default Settings
