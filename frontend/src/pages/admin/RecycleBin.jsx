import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { notify } from '../../utils/notify'
import {
  listRecycleItems,
  purgeRecycleItem,
  restoreRecycleItem
} from '../../services/recycleBin'

const ENTITY_LABEL_KEYS = {
  finance_record: 'loanPortfolio',
  customer: 'customer',
  agent: 'agent',
  agent_deactivation: 'agent',
  category: 'collectionCategory',
  assignment: 'agentAssignment',
  settlement: 'agentSettlement'
}

function RecycleBin() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyIds, setBusyIds] = useState([])
  const busy = busyIds.length > 0

  const loadItems = async () => {
    setLoading(true)
    setError('')
    const { items: nextItems, error: loadError } = await listRecycleItems()
    if (loadError) setError(loadError.message)
    else setItems(nextItems)
    setLoading(false)
  }

  useEffect(() => {
    loadItems()
  }, [])

  const handleRestore = async (item) => {
    const label = item.entity_label || item.entity_id
    if (!window.confirm(t('confirmRestoreRecycleItem', { label }))) return

    setBusyIds((ids) => [...ids, item.id])
    const restored = await restoreRecycleItem({ item, t, notify })
    setBusyIds((ids) => ids.filter((busyId) => busyId !== item.id))
    if (restored) await loadItems()
  }

  const handlePurge = async (item) => {
    const label = item.entity_label || item.entity_id
    if (!window.confirm(t('confirmPurgeRecycleItem', { label }))) return

    setBusyIds((ids) => [...ids, item.id])
    const purged = await purgeRecycleItem({ item, t, notify })
    setBusyIds((ids) => ids.filter((busyId) => busyId !== item.id))
    if (purged) await loadItems()
  }

  return (
    <div className="customer-profile-page">
      <div className="customer-profile-header">
        <div>
          <p>{t('appName')}</p>
          <h1>{t('recycleBin')}</h1>
          <span>{t('recycleBinDescription')}</span>
        </div>
        <button className="back-button" onClick={() => navigate('/admin')}>
          ← {t('back')}
        </button>
      </div>

      <div className="daily-manage-section">
        <button
          className="back-button"
          onClick={loadItems}
          disabled={loading}
        >
          {t('refresh')}
        </button>

        {error && <p role="alert">{error}</p>}

        {loading ? (
          <p>{t('loading')}</p>
        ) : items.length === 0 ? (
          <p>{t('recycleBinEmpty')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>{t('recycleBinType')}</th>
                  <th>{t('recycleBinItem')}</th>
                  <th>{t('recycleBinDeletedAt')}</th>
                  <th>{t('recycleBinActions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {t(ENTITY_LABEL_KEYS[item.entity_type] || 'recycleBinItem')}
                    </td>
                    <td>{item.entity_label || item.entity_id}</td>
                    <td>
                      {item.deleted_at
                        ? new Date(item.deleted_at).toLocaleString(
                            {
                              en: 'en-IN',
                              ta: 'ta-IN',
                              hi: 'hi-IN',
                              ml: 'ml-IN',
                              te: 'te-IN',
                              kn: 'kn-IN'
                            }[i18n.resolvedLanguage] || 'en-IN'
                          )
                        : '-'}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          className="record-payment-button"
                          disabled={busy}
                          onClick={() => handleRestore(item)}
                        >
                          {t('recycleBinRestore')}
                        </button>
                        <button
                          className="record-payment-button table-delete-button"
                          disabled={busy}
                          onClick={() => handlePurge(item)}
                        >
                          {t('recycleBinDeleteForever')}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

export default RecycleBin
