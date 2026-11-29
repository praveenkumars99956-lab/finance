import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { supabase } from '../services/supabase'


async function withTimeout(request, label) {
  let timer

  try {
    return await Promise.race([
      request,

      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(label + ' timed out.')),
          20000
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function EvidenceHistory({
  financeId,
  payments
}) {
  const { t } = useTranslation()

  const [rows, setRows] =
    useState([])

  const [error, setError] =
    useState('')

  const [loading, setLoading] =
    useState(true)

  const [photo, setPhoto] =
    useState(null)

  const photoVersion =
    useRef(0)


  useEffect(() => {
    let active = true

    photoVersion.current += 1

    setRows([])
    setError('')
    setPhoto(null)
    setLoading(true)

    if (!financeId) {
      setLoading(false)
      return
    }

    withTimeout(
      supabase
        .from(
          'collection_evidence'
        )
        .select(
          'id, payment_id, latitude, longitude, gps_accuracy, proof_file_path, proof_file_name, captured_at'
        )
        .eq(
          'finance_record_id',
          financeId
        )
        .order(
          'captured_at',
          {
            ascending: false
          }
        ),
      'Loading evidence history'
    )
      .then(
        ({
          data,
          error
        }) => {
          if (!active) {
            return
          }

          if (error) {
            setError(
              t(
                'unableToLoadEvidence',
                {
                  message:
                    error.message
                }
              )
            )
          } else {
            setRows(
              data || []
            )
          }
        }
      )
      .catch((error) => {
        if (active) {
          setError(
            error.message
          )
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })

    return () => {
      active = false
      photoVersion.current += 1
    }
  }, [
    financeId,
    payments,
    t
  ])


  async function viewPhoto(
    row
  ) {
    const version =
      ++photoVersion.current

    try {
      const {
        data,
        error
      } = await withTimeout(
        supabase.storage
          .from(
            'collection-proofs'
          )
          .createSignedUrl(
            row.proof_file_path,
            300
          ),
        'Opening proof photo'
      )

      if (
        version !==
        photoVersion.current
      ) {
        return
      }

      if (error) {
        throw error
      }

      setPhoto({
        url: data.signedUrl,

        name:
          row.proof_file_name ||
          t('paymentProof')
      })
    } catch (error) {
      if (
        version ===
        photoVersion.current
      ) {
        setError(
          t(
            'unableToOpenProof',
            {
              message:
                error.message
            }
          )
        )
      }
    }
  }


  return (
    <div className="daily-manage-section">

      <h2>
        {t(
          'gpsAndProofHistory'
        )}
      </h2>

      {loading && (
        <p>
          {t(
            'loadingEvidence'
          )}
        </p>
      )}

      {error && (
        <p role="alert">
          {error}
        </p>
      )}

      {!loading &&
        !error &&
        !rows.length && (
          <p>
            {t(
              'noSavedEvidence'
            )}
          </p>
        )}

      {rows.map((row) => {
        const payment =
          (
            payments || []
          ).find(
            (item) =>
              String(
                item.id
              ) ===
              String(
                row.payment_id
              )
          )

        const hasGps =
          row.latitude !==
            null &&
          row.longitude !==
            null &&
          Number.isFinite(
            Number(
              row.latitude
            )
          ) &&
          Number.isFinite(
            Number(
              row.longitude
            )
          )

        return (
          <div
            key={row.id}
            style={{
              padding:
                '14px 0',

              borderBottom:
                '1px solid #e5e7eb'
            }}
          >
            <strong>
              {row.payment_id
                ? t(
                    'paymentNumber',
                    {
                      number:
                        row.payment_id
                    }
                  )
                : t(
                    'loanCreationEvidenceLabel'
                  )}

              {payment
                ? ` · ₹${Number(
                    payment.payment_amount
                  ).toLocaleString(
                    'en-IN'
                  )} · ${
                    payment.payment_date
                  }`
                : ''}
            </strong>

            <div
              style={{
                display: 'flex',
                gap: '12px',
                flexWrap:
                  'wrap',
                marginTop:
                  '10px'
              }}
            >
              {hasGps ? (
                <a
                  href={`https://www.google.com/maps?q=${Number(
                    row.latitude
                  )},${Number(
                    row.longitude
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t(
                    'viewGpsLocation'
                  )}
                </a>
              ) : (
                <span>
                  {t(
                    'noGpsSaved'
                  )}
                </span>
              )}

              {row.proof_file_path ? (
                <button
                  type="button"
                  className="back-button"
                  onClick={() =>
                    viewPhoto(
                      row
                    )
                  }
                >
                  {t(
                    'viewProofPhoto'
                  )}
                </button>
              ) : (
                <span>
                  {t(
                    'noPhotoSaved'
                  )}
                </span>
              )}
            </div>
          </div>
        )
      })}

      {photo && (
        <div
          style={{
            marginTop:
              '16px'
          }}
        >
          <button
            type="button"
            className="back-button"
            onClick={() => {
              photoVersion.current +=
                1

              setPhoto(null)
            }}
          >
            {t(
              'closePhoto'
            )}
          </button>

          <img
            src={photo.url}
            alt={photo.name}
            style={{
              display:
                'block',

              maxWidth:
                '100%',

              maxHeight:
                '500px',

              marginTop:
                '12px'
            }}
          />
        </div>
      )}

    </div>
  )
}
