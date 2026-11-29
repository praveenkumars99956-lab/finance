import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { writeAuditLog } from '../services/auditLog'
import {
  getGpsRequestDecision,
  readLoanCreationRequirements,
  saveLoanCreationEvidence,
  validateLoanCreationEvidence
} from '../services/loanCreationEvidence'

export function useLoanCreationEvidence(module) {
  const { t } = useTranslation()

  const [location, setLocation] = useState(null)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState('')
  const [gpsLoading, setGpsLoading] = useState(false)
  const [requirements, setRequirements] = useState(null)
  const [message, setMessage] = useState('')
  const [fileKey, setFileKey] = useState(0)

  const gpsVersion = useRef(0)

  function auditEvent(action, details = {}) {
    void writeAuditLog({
      action,
      entityType: 'collection_evidence',
      entityId: null,
      details: {
        module: module || 'loan_creation',
        ...details
      }
    })
  }

  useEffect(() => {
    const url = file
      ? URL.createObjectURL(file)
      : ''

    setPreview(url)

    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])

  useEffect(() => {
    let active = true

    setLocation(null)
    setFile(null)
    setGpsLoading(false)
    setMessage('')
    setFileKey((key) => key + 1)
    gpsVersion.current += 1

    readLoanCreationRequirements()
      .then((value) => {
        if (active) setRequirements(value)
      })
      .catch(() => {
        if (active) {
          setRequirements({
            gps: true,
            proof: true,
            geotaggingEnabled: true,
            settingsUnavailable: true
          })
          setMessage(
            t('loanCreationSettingsUnavailable')
          )
        }
      })

    return () => {
      active = false
      gpsVersion.current += 1
    }
  }, [t, module])

  async function captureGps() {
    const decision = getGpsRequestDecision({ module, requirements })

    if (decision === 'global_setting_disabled') {
      auditEvent('geo_metadata_omitted', {
        reason: decision
      })
      setMessage(t('gpsDisabledInSettings'))
      return
    }

    if (decision === 'module_out_of_scope') {
      auditEvent('geo_metadata_omitted', {
        reason: decision
      })
      setMessage(t('gpsNotAvailableForModule'))
      return
    }

    if (!navigator.geolocation) {
      setMessage(t('gpsUnsupported'))
      return
    }

    const version = ++gpsVersion.current

    setGpsLoading(true)
    setLocation(null)
    setMessage('')

    let permission = null

    if (navigator.permissions?.query) {
      try {
        permission = await navigator.permissions.query({
          name: 'geolocation'
        })
      } catch {
        permission = null
      }
    }

    if (version !== gpsVersion.current) return

    if (permission?.state === 'denied') {
      setGpsLoading(false)
      auditEvent('geo_tagging_failed', {
        reason: 'permission_denied'
      })
      setMessage(t('gpsPermissionDenied'))
      return
    }

    auditEvent('geo_tagging_attempted')

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (version !== gpsVersion.current) return

        setLocation({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy
        })
        setGpsLoading(false)
        auditEvent('geo_metadata_captured')
      },
      (error) => {
        if (version !== gpsVersion.current) return

        setGpsLoading(false)
        auditEvent('geo_tagging_failed', {
          reason: `code_${error.code}`
        })

        if (error.code === 1) {
          setMessage(t('gpsPermissionDenied'))
        } else if (error.code === 2) {
          setMessage(t('gpsLocationUnavailable'))
        } else if (error.code === 3) {
          setMessage(t('gpsRequestTimedOut'))
        } else {
          setMessage(t('gpsCaptureFailed'))
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      }
    )
  }

  function selectFile(event) {
    const selected = event.target.files?.[0]

    setFile(null)
    setMessage('')

    if (!selected) return

    if (!selected.type.startsWith('image/')) {
      event.target.value = ''
      setMessage(t('selectImageFile'))
      return
    }

    if (selected.size > 5 * 1024 * 1024) {
      event.target.value = ''
      setMessage(t('proofImageMaxSize'))
      return
    }

    setFile(selected)
  }

  function validate() {
    const message =
      validateLoanCreationEvidence({
        location,
        file,
        requirements,
        gpsLoading,
        module,
        t
      })

    if (message) setMessage(message)

    return !message
  }

  async function save(financeRecordId, createdBy) {
    const result =
      await saveLoanCreationEvidence({
        financeRecordId,
        location,
        file,
        createdBy,
        module,
        geotaggingEnabled:
          requirements?.geotaggingEnabled !== false
      })

    if (result.error) {
      const message =
        t('loanCreationEvidenceFailed', {
          message:
            result.error.message ||
            String(result.error)
        })

      setMessage(message)

      return {
        error: new Error(message)
      }
    }

    return { error: null }
  }

  return {
    location,
    file,
    preview,
    gpsLoading,
    requirements,
    message,
    fileKey,
    captureGps,
    selectFile,
    validate,
    save,
    setMessage
  }
}

export function LoanCreationEvidence({
  evidence,
  disabled
}) {
  const { t } = useTranslation()

  return (
    <div className="loan-creation-evidence">
      <h3>
        {t('loanCreationEvidence')}
      </h3>

      <p className="loan-creation-evidence-status">
        {evidence.requirements
          ? `${t('gps')} ${
              evidence.requirements.gps
                ? t('required')
                : t('optional')
            } · ${t('photo')} ${
              evidence.requirements.proof
                ? t('required')
                : t('optional')
            } · ${t('allowPhotoGeotagging')} ${
              evidence.requirements.geotaggingEnabled !== false
                ? t('yes')
                : t('no')
            }`
          : t('loadingCollectionRequirements')}
      </p>

      {evidence.message && (
        <p
          className="loan-creation-evidence-error"
          role="alert"
        >
          {evidence.message}
        </p>
      )}

      <div className="loan-creation-evidence-grid">
        <div className="loan-creation-evidence-card">
          <strong>{t('gps')}</strong>

          <button
            type="button"
            className="back-button"
            disabled={
              disabled ||
              evidence.gpsLoading ||
              evidence.requirements?.geotaggingEnabled === false
            }
            onClick={evidence.captureGps}
          >
            {evidence.gpsLoading
              ? t('capturingGps')
              : evidence.location
                ? t('captureGpsAgain')
                : t('captureGps')}
          </button>

          {evidence.requirements?.geotaggingEnabled === false && (
            <p className="loan-creation-evidence-status">
              {t('gpsDisabledInSettings')}
            </p>
          )}

          {evidence.location && (
            <div className="loan-creation-evidence-detail">
              <span>
                {t('gpsCaptured')}
              </span>
              <span>
                {t('latitude')}:{' '}
                {Number(
                  evidence.location.latitude
                ).toFixed(6)}
              </span>
              <span>
                {t('longitude')}:{' '}
                {Number(
                  evidence.location.longitude
                ).toFixed(6)}
              </span>
              <span>
                {t('accuracy')}:{' '}
                {evidence.location.accuracy
                  ? `${Math.round(
                      evidence.location.accuracy
                    )} ${t('meters')}`
                  : '-'}
              </span>
            </div>
          )}
        </div>

        <div className="loan-creation-evidence-card">
          <label
            htmlFor="loan-creation-proof"
          >
            {t('proofPhotoMaximum')}
          </label>

          <input
            id="loan-creation-proof"
            key={evidence.fileKey}
            type="file"
            accept="image/*"
            capture="environment"
            disabled={disabled}
            onChange={evidence.selectFile}
          />

          {evidence.file && (
            <div className="loan-creation-evidence-detail">
              <span>
                {t('proofSelected')}
              </span>
              <span>
                {evidence.file.name}
              </span>
            </div>
          )}

          {evidence.preview && (
            <img
              src={evidence.preview}
              alt={t('collectionProofPreview')}
              className="loan-creation-evidence-preview"
            />
          )}
        </div>
      </div>
    </div>
  )
}
