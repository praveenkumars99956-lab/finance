import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AUTO_CEASE_STATUSES,
  AUTO_RECOVERY_TRANSITIONS
} from '../../utils/autoFinanceCalc'
import { formatMoney as formatMoneyValue, getLocale } from '../../utils/money'
import { notify } from '../../utils/notify'
import {
  linkAssignedCasePenalty,
  listAssignedCaseEvents,
  listAssignedCasePenalties,
  listAssignedCeasePenaltyLinks,
  listAssignedVehicleDocuments,
  updateAssignedCeaseStatus,
  updateAssignedRecoveryStatus,
  uploadAssignedVehicleDocument
} from '../../services/agentAutoFinance'

const DOC_TYPES = [
  ['aadhar', 'Aadhaar'],
  ['rc_book', 'RC Book'],
  ['mparivahan', 'mParivahan'],
  ['challan', 'Challan'],
  ['car_details', 'Car details'],
  ['do_sheet', 'DO sheet'],
  ['jameen_proof', 'Jameen proof'],
  ['other', 'Other']
]

const fieldStyle = {
  width: '100%',
  padding: '7px 9px',
  border: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))',
  borderRadius: 8,
  background: 'var(--fs-agent-header-bg, rgba(255,255,255,0.92))',
  color: 'var(--fs-agent-heading, #1a0a3b)',
  fontSize: 13
}

const labelStyle = {
  display: 'block',
  fontSize: 11,
  color: 'var(--fs-agent-muted, #6b5c86)',
  marginBottom: 4
}

function AgentRecoveryCaseDetail({ caseRow, agentId, onChanged }) {
  const { t, i18n } = useTranslation()

  const [busy, setBusy] = useState(false)
  const [documents, setDocuments] = useState([])
  const [penalties, setPenalties] = useState([])
  const [links, setLinks] = useState([])
  const [events, setEvents] = useState([])

  const [ceaseStatus, setCeaseStatus] = useState('not_ceased')
  const [ceaseReference, setCeaseReference] = useState('')
  const [ceaseNotes, setCeaseNotes] = useState('')

  const [recoveryStatus, setRecoveryStatus] = useState(caseRow?.status || 'open')
  const [recoveryNote, setRecoveryNote] = useState('')

  const [documentType, setDocumentType] = useState('rc_book')
  const [documentFile, setDocumentFile] = useState(null)

  const [penaltyId, setPenaltyId] = useState('')
  const [penaltyNote, setPenaltyNote] = useState('')

  useEffect(() => {
    const nextTransitions = AUTO_RECOVERY_TRANSITIONS[caseRow?.status] || []
    setCeaseStatus(caseRow?.cease_status || 'not_ceased')
    setCeaseReference(caseRow?.cease_reference || '')
    setRecoveryStatus(nextTransitions[0] || caseRow?.status || 'open')
    setRecoveryNote('')
    setDocumentFile(null)
    setPenaltyId('')
    setPenaltyNote('')
  }, [caseRow?.id, caseRow?.status, caseRow?.cease_status, caseRow?.cease_reference])

  useEffect(() => {
    loadDetail()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseRow?.id])

  const formatMoney = (value) => formatMoneyValue(value, i18n.resolvedLanguage)

  const formatDate = (value) => {
    if (!value) return '-'
    const datePart = String(value).split('T')[0]
    const date = new Date(`${datePart}T00:00:00`)
    if (Number.isNaN(date.getTime())) return '-'
    return date.toLocaleDateString(getLocale(i18n.resolvedLanguage))
  }

  async function loadDetail() {
    const [docsResult, penaltiesResult, linksResult, eventsResult] = await Promise.all([
      listAssignedVehicleDocuments(caseRow, agentId),
      listAssignedCasePenalties(caseRow, agentId),
      listAssignedCeasePenaltyLinks(caseRow, agentId),
      listAssignedCaseEvents(caseRow.id)
    ])

    if (docsResult.error) notify(t('unableLoadAutoFinanceCases', { message: docsResult.error.message }))
    if (penaltiesResult.error) notify(t('unableLoadAutoFinanceCases', { message: penaltiesResult.error.message }))
    if (linksResult.error) notify(t('unableLoadAutoFinanceCases', { message: linksResult.error.message }))
    if (eventsResult.error) notify(t('unableLoadAutoFinanceCases', { message: eventsResult.error.message }))

    setDocuments(docsResult.data || [])
    setPenalties(penaltiesResult.data || [])
    setLinks(linksResult.data || [])
    setEvents(eventsResult.data || [])
  }

  async function runAction(action, successKey) {
    setBusy(true)
    try {
      const result = await action()
      if (result?.error) {
        notify(t('unableLoadAutoFinanceCases', { message: result.error.message }))
        return
      }
      if (successKey) notify(t(successKey))
      await loadDetail()
      if (onChanged) await onChanged()
    } finally {
      setBusy(false)
    }
  }

  const transitions = AUTO_RECOVERY_TRANSITIONS[caseRow?.status] || []
  const linkedPenaltyIds = new Set(
    (links || []).map((link) => String(link.penalty_ledger_id))
  )
  const availablePenalties = (penalties || []).filter(
    (penalty) => !linkedPenaltyIds.has(String(penalty.id))
  )

  const sectionStyle = {
    borderTop: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))',
    paddingTop: 12
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={sectionStyle}>
        <h4 style={{ margin: '0 0 8px' }}>{t('ceaseStatusUpdate', 'Cease status update')}</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          <div>
            <label style={labelStyle} htmlFor={`cease-status-${caseRow.id}`}>
              {t('ceaseStatus', 'Cease status')}
            </label>
            <select
              id={`cease-status-${caseRow.id}`}
              style={fieldStyle}
              value={ceaseStatus}
              onChange={(event) => setCeaseStatus(event.target.value)}
              disabled={busy}
            >
              {AUTO_CEASE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(status, { defaultValue: status.replaceAll('_', ' ') })}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label style={labelStyle} htmlFor={`cease-ref-${caseRow.id}`}>
              {t('reference', 'Reference')}
            </label>
            <input
              id={`cease-ref-${caseRow.id}`}
              style={fieldStyle}
              value={ceaseReference}
              onChange={(event) => setCeaseReference(event.target.value)}
              placeholder={t('referencePlaceholder', 'Notice / seizure reference')}
              disabled={busy}
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle} htmlFor={`cease-notes-${caseRow.id}`}>
              {t('notes', 'Notes')}
            </label>
            <textarea
              id={`cease-notes-${caseRow.id}`}
              style={{ ...fieldStyle, minHeight: 64, resize: 'vertical' }}
              value={ceaseNotes}
              onChange={(event) => setCeaseNotes(event.target.value)}
              disabled={busy}
            />
          </div>
        </div>
        <button
          type="button"
          className="login-button"
          style={{ width: 'auto', marginTop: 10 }}
          disabled={busy}
          onClick={() =>
            runAction(
              () => updateAssignedCeaseStatus(caseRow, agentId, ceaseStatus, {
                reference: ceaseReference,
                notes: ceaseNotes
              }),
              'ceaseStatusSaved'
            )
          }
        >
          {t('saveCeaseStatus', 'Save cease status')}
        </button>
      </div>

      <div style={sectionStyle}>
        <h4 style={{ margin: '0 0 8px' }}>{t('recoveryStatusUpdate', 'Recovery status update')}</h4>
        {transitions.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--fs-agent-muted, #6b5c86)' }}>
            {t('noFurtherRecoveryStatus', 'No further status changes are available.')}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            <div>
              <label style={labelStyle} htmlFor={`recovery-status-${caseRow.id}`}>
                {t('status')}
              </label>
              <select
                id={`recovery-status-${caseRow.id}`}
                style={fieldStyle}
                value={recoveryStatus}
                onChange={(event) => setRecoveryStatus(event.target.value)}
                disabled={busy}
              >
                {transitions.map((status) => (
                  <option key={status} value={status}>
                    {t(status, { defaultValue: status.replaceAll('_', ' ') })}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={labelStyle} htmlFor={`recovery-note-${caseRow.id}`}>
                {t('notes', 'Notes')}
              </label>
              <textarea
                id={`recovery-note-${caseRow.id}`}
                style={{ ...fieldStyle, minHeight: 64, resize: 'vertical' }}
                value={recoveryNote}
                onChange={(event) => setRecoveryNote(event.target.value)}
                disabled={busy}
              />
            </div>
            <button
              type="button"
              className="login-button"
              style={{ width: 'auto' }}
              disabled={busy}
              onClick={() =>
                runAction(
                  () => updateAssignedRecoveryStatus(caseRow, agentId, recoveryStatus, recoveryNote),
                  'recoveryStatusSaved'
                )
              }
            >
              {t('updateRecoveryStatus', 'Update recovery status')}
            </button>
          </div>
        )}
      </div>

      <div style={sectionStyle}>
        <h4 style={{ margin: '0 0 8px' }}>{t('documentCapture', 'Document capture')}</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          <div>
            <label style={labelStyle} htmlFor={`doc-type-${caseRow.id}`}>
              {t('documentType', 'Document type')}
            </label>
            <select
              id={`doc-type-${caseRow.id}`}
              style={fieldStyle}
              value={documentType}
              onChange={(event) => setDocumentType(event.target.value)}
              disabled={busy}
            >
              {DOC_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {t(value, label)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label style={labelStyle} htmlFor={`doc-file-${caseRow.id}`}>
              {t('file', 'File')}
            </label>
            <input
              id={`doc-file-${caseRow.id}`}
              type="file"
              style={{ ...fieldStyle, padding: 6 }}
              onChange={(event) => setDocumentFile(event.target.files?.[0] || null)}
              disabled={busy}
            />
          </div>
        </div>
        <button
          type="button"
          className="login-button"
          style={{ width: 'auto', marginTop: 10 }}
          disabled={busy}
          onClick={() =>
            runAction(
              () => uploadAssignedVehicleDocument(caseRow, agentId, {
                documentType,
                file: documentFile
              }),
              'documentUploaded'
            )
          }
        >
          {t('uploadDocument', 'Upload document')}
        </button>

        <div style={{ display: 'grid', gap: 6, marginTop: 12 }}>
          {documents.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--fs-agent-muted, #6b5c86)' }}>
              {t('noDocumentsUploaded', 'No documents uploaded yet.')}
            </span>
          ) : documents.map((doc) => (
            <div
              key={doc.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                alignItems: 'center',
                padding: '7px 9px',
                border: '1px solid var(--fs-agent-border, rgba(53,16,120,0.12))',
                borderRadius: 8,
                fontSize: 12
              }}
            >
              <span style={{ minWidth: 0, wordBreak: 'break-word' }}>
                {t(doc.document_type, { defaultValue: doc.document_type })} · {doc.file_name || '-'}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <span style={{ color: 'var(--fs-agent-muted, #6b5c86)' }}>
                  {t(doc.verification_status, { defaultValue: doc.verification_status })}
                </span>
                {doc.view_url && (
                  <a
                    href={doc.view_url}
                    target="_blank"
                    rel="noreferrer"
                    className="back-button"
                    style={{ textDecoration: 'none', padding: '3px 8px', fontSize: 11 }}
                  >
                    {t('viewDocument', 'View')}
                  </a>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div style={sectionStyle}>
        <h4 style={{ margin: '0 0 8px' }}>{t('linkedPenalties', 'Linked penalties')}</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          <div>
            <label style={labelStyle} htmlFor={`penalty-${caseRow.id}`}>
              {t('penalty', 'Penalty')}
            </label>
            <select
              id={`penalty-${caseRow.id}`}
              style={fieldStyle}
              value={penaltyId}
              onChange={(event) => setPenaltyId(event.target.value)}
              disabled={busy || availablePenalties.length === 0}
            >
              <option value="">{availablePenalties.length ? t('selectPenalty', 'Select a penalty') : t('noPenaltiesAvailable', 'No penalties available')}</option>
              {availablePenalties.map((penalty) => (
                <option key={penalty.id} value={penalty.id}>
                  #{penalty.id} · ₹{formatMoney(penalty.penalty_amount)} · {t(penalty.status, { defaultValue: penalty.status })}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label style={labelStyle} htmlFor={`penalty-note-${caseRow.id}`}>
              {t('notes', 'Notes')}
            </label>
            <input
              id={`penalty-note-${caseRow.id}`}
              style={fieldStyle}
              value={penaltyNote}
              onChange={(event) => setPenaltyNote(event.target.value)}
              disabled={busy}
            />
          </div>
        </div>
        <button
          type="button"
          className="back-button"
          style={{ width: 'auto', marginTop: 10 }}
          disabled={busy || !penaltyId}
          onClick={() =>
            runAction(
              () => linkAssignedCasePenalty(caseRow, agentId, penaltyId, penaltyNote),
              'penaltyLinked'
            )
          }
        >
          {t('linkPenalty', 'Link penalty')}
        </button>

        <div style={{ display: 'grid', gap: 6, marginTop: 12 }}>
          {(links || []).map((link) => (
            <div
              key={link.id}
              style={{
                fontSize: 12,
                padding: '6px 9px',
                borderRadius: 8,
                background: 'var(--fs-agent-link-active-bg, rgba(53,16,120,0.1))',
                color: 'var(--fs-agent-link-active, #351078)'
              }}
            >
              #{link.penalty_ledger_id} · ₹{formatMoney(
                link.auto_penalty_ledger?.penalty_amount || 0
              )}
              {link.notes ? ` · ${link.notes}` : ''}
            </div>
          ))}
        </div>
      </div>

      <div style={sectionStyle}>
        <h4 style={{ margin: '0 0 8px' }}>{t('recoveryHistory', 'Recovery history')}</h4>
        {events.length === 0 ? (
          <span style={{ fontSize: 12, color: 'var(--fs-agent-muted, #6b5c86)' }}>
            {t('noRecoveryEvents', 'No recovery events recorded yet.')}
          </span>
        ) : (
          <div style={{ display: 'grid', gap: 6 }}>
            {events.map((event) => (
              <div key={event.id} style={{ fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <strong>{formatDate(event.event_at)}</strong>
                <span>{t(event.event_type, { defaultValue: String(event.event_type).replaceAll('_', ' ') })}</span>
                {event.notes ? <span style={{ color: 'var(--fs-agent-muted, #6b5c86)' }}>{event.notes}</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default AgentRecoveryCaseDetail
