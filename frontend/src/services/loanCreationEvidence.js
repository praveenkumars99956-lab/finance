import { writeAuditLog } from './auditLog'
import { supabase } from './supabase'
import { getCurrentWorkspaceId } from './workspaces'

export const GEO_TAGGED_MODULES = new Set([
  'daily',
  'weekly',
  'monthly',
  'interest_only'
])

export function isGeoTaggedModule(module) {
  return GEO_TAGGED_MODULES.has(module)
}

export function getGpsRequestDecision({ module, requirements }) {
  if (requirements?.geotaggingEnabled === false) {
    return 'global_setting_disabled'
  }

  if (!module || !isGeoTaggedModule(module)) {
    return 'module_out_of_scope'
  }

  return 'allowed'
}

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

async function readSettings(includeGeotagging) {
  const columns = includeGeotagging
    ? 'allow_photo_geotagging, require_gps, require_collection_proof'
    : 'require_gps, require_collection_proof'

  const { data, error } = await withTimeout(
    supabase
      .from('app_settings')
      .select(columns)
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle(),
    'Loading loan creation settings'
  )

  if (error) throw error

  return {
    // Older projects may not have the new column yet. Preserve the existing
    // behaviour until the migration is applied.
    geotaggingEnabled:
      !includeGeotagging ||
      data?.allow_photo_geotagging !== false,
    gps: data?.require_gps !== false,
    proof: data?.require_collection_proof !== false
  }
}

export async function readLoanCreationRequirements() {
  try {
    return await readSettings(true)
  } catch (error) {
    const message = String(error?.message || error || '')

    if (!message.includes('allow_photo_geotagging')) {
      throw error
    }

    return readSettings(false)
  }
}

export function validateLoanCreationEvidence({
  location,
  file,
  requirements,
  gpsLoading,
  module,
  t
}) {
  if (gpsLoading) {
    return t('loanCreationGpsPending')
  }

  if (requirements?.settingsUnavailable) {
    return t('loanCreationSettingsUnavailable')
  }

  const scoped = module ? isGeoTaggedModule(module) : true
  const geotaggingEnabled =
    requirements?.geotaggingEnabled !== false

  // An unread settings response must fail closed, just like a failed request.
  const requireGps = scoped && requirements?.gps !== false
  const requireProof = scoped && requirements?.proof !== false

  if (requireGps && !geotaggingEnabled) {
    return t('gpsDisabledInSettings')
  }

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
  createdBy,
  module,
  geotaggingEnabled
}) {
  const scoped = module ? isGeoTaggedModule(module) : true
  const embedGps =
    geotaggingEnabled !== false && scoped

  const audit = (action) =>
    writeAuditLog({
      action,
      entityType: 'collection_evidence',
      entityId: financeRecordId ?? null,
      details: {
        module: module || 'loan_creation',
        geotagging_enabled: embedGps,
        gps_present: Boolean(embedGps && location),
        photo_present: Boolean(file)
      }
    })

  if (!financeRecordId) {
    await audit('geo_metadata_save_failed')

    return {
      error: new Error('Missing finance record id.')
    }
  }

  if (!location && !file) {
    await audit('geo_metadata_omitted')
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
      await audit('geo_metadata_save_failed')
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
        latitude: embedGps
          ? location?.latitude ?? null
          : null,
        longitude: embedGps
          ? location?.longitude ?? null
          : null,
        gps_accuracy: embedGps
          ? location?.accuracy ?? null
          : null,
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

  await audit(
    error
      ? 'geo_metadata_save_failed'
      : embedGps && location
        ? 'geo_metadata_embedded'
        : 'geo_metadata_omitted'
  )

  return { error: error || null }
}
