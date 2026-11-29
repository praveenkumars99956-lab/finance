import { supabase } from './supabase'
import { getCurrentWorkspaceId } from './workspaces'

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

export async function readLoanCreationRequirements() {
  const { data, error } = await withTimeout(
    supabase
      .from('app_settings')
      .select('require_gps, require_collection_proof')
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle(),
    'Loading loan creation settings'
  )

  if (error) throw error

  return {
    gps: data?.require_gps !== false,
    proof: data?.require_collection_proof !== false
  }
}

export function validateLoanCreationEvidence({
  location,
  file,
  requirements,
  gpsLoading,
  t
}) {
  if (gpsLoading) {
    return t('loanCreationGpsPending')
  }

  // An unread settings response must fail closed, just like a failed request.
  const requireGps = requirements?.gps !== false
  const requireProof = requirements?.proof !== false

  if (requireGps && !location) {
    return t('loanCreationGpsRequired')
  }

  if (requireProof && !file) {
    return t('loanCreationPhotoRequired')
  }

  return ''
}

export async function saveLoanCreationEvidence({
  financeRecordId,
  location,
  file,
  createdBy
}) {
  if (!financeRecordId) {
    return {
      error: new Error('Missing finance record id.')
    }
  }

  if (!location && !file) {
    return { error: null }
  }

  let proofPath = null

  const uniqueId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `loan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

  if (file) {
    const extension =
      file.name
        .split('.')
        .pop()
        ?.toLowerCase()
        .replace(/[^a-z0-9]/g, '') || 'jpg'

    const workspaceId =
      await getCurrentWorkspaceId()

    proofPath =
      `workspaces/${workspaceId}/finance-${financeRecordId}` +
      `/loan-creation-${createdBy || 'admin'}-` +
      `${uniqueId}.${extension}`

    const upload = await withTimeout(
      supabase.storage
        .from('collection-proofs')
        .upload(proofPath, file, {
          upsert: false,
          contentType: file.type
        }),
      'Uploading loan creation proof'
    )

    if (upload.error) {
      return { error: upload.error }
    }
  }

  const { error } = await withTimeout(
    supabase
      .from('collection_evidence')
      .insert({
        finance_record_id: financeRecordId,
        payment_id: null,
        agent_id: null,
        created_by: createdBy || null,
        latitude: location?.latitude ?? null,
        longitude: location?.longitude ?? null,
        gps_accuracy: location?.accuracy ?? null,
        proof_file_path: proofPath,
        proof_file_name: file?.name ?? null
      }),
    'Saving loan creation evidence'
  )

  if (error && proofPath) {
    await supabase.storage
      .from('collection-proofs')
      .remove([proofPath])
  }

  return { error: error || null }
}
