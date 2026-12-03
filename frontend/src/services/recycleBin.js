import { writeAuditLog } from './auditLog'
import { supabase } from './supabase'

/**
 * Restore and purge operations for the admin Recycle Bin.
 *
 * Snapshots are created by database triggers in the same transaction as each
 * destructive action, so this service only reads them and writes them back.
 * Restore runs as a database RPC that locks the snapshot and restores all
 * business rows in one transaction, so concurrent admins cannot restore an
 * item that another admin has already handled. All operations are online-only.
 */

function notifyError(t, notify, key, error) {
  console.error(`${key}:`, error)
  if (!notify) return
  notify(
    t(key, { message: error?.message || String(error || t('tryAgain')) }),
    'error'
  )
}

const LIST_PAGE_SIZE = 1000

export async function listRecycleItems() {
  const items = []
  let cursor = null

  while (true) {
    let query = supabase
      .from('recycle_bin')
      .select('id, entity_type, entity_id, entity_label, payload, deleted_by, deleted_at')
      .order('deleted_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(LIST_PAGE_SIZE)

    if (cursor) {
      // Keyset paging: an earlier row purged between pages cannot shift later
      // rows into the next window and make us skip the oldest snapshot.
      query = query.or(
        `deleted_at.lt.${cursor.deletedAt},` +
          `and(deleted_at.eq.${cursor.deletedAt},id.lt.${cursor.id})`
      )
    }

    const { data, error } = await query
    if (error) return { items, error }

    const page = data || []
    items.push(...page)
    if (page.length < LIST_PAGE_SIZE) break

    const last = page[page.length - 1]
    cursor = {
      // Keep the database value's microsecond precision; only normalise the
      // UTC suffix so the PostgREST filter does not carry a literal '+'.
      deletedAt: String(last.deleted_at).replace(/\+00:00$/, 'Z'),
      id: last.id
    }
  }

  return { items, error: null }
}

export async function restoreRecycleItem({ item, t, notify }) {
  if (!item?.id) {
    notifyError(t, notify, 'recycleBinRestoreFailed', new Error('Invalid recycle-bin item'))
    return false
  }

  const { data, error } = await supabase.rpc('finance_recycle_bin_restore', {
    p_item_id: item.id
  })

  if (error || !data?.ok) {
    notifyError(
      t,
      notify,
      'recycleBinRestoreFailed',
      error || new Error(data?.reason || 'restore failed')
    )
    return false
  }

  await writeAuditLog({
    action: 'recycle_bin.restored',
    entityType: 'recycle_bin',
    entityId: item.id,
    details: {
      sourceEntityType: data.entity_type,
      sourceEntityId: data.entity_id,
      label: data.label || null
    }
  })

  notify?.(t('recycleBinRestoredSuccessfully'), 'success')
  return true
}

export async function purgeRecycleItem({ item, t, notify }) {
  if (!item?.id) return false

  const { data, error } = await supabase
    .from('recycle_bin')
    .delete()
    .eq('id', item.id)
    .select('id')
    .maybeSingle()

  if (error || !data?.id) {
    notifyError(t, notify, 'recycleBinPurgeFailed', error || new Error('no row purged'))
    return false
  }

  await writeAuditLog({
    action: 'recycle_bin.purged',
    entityType: 'recycle_bin',
    entityId: item.id,
    details: {
      sourceEntityType: item.entity_type,
      sourceEntityId: item.entity_id,
      label: item.entity_label || null
    }
  })

  notify?.(t('recycleBinPurgedSuccessfully'), 'success')
  return true
}
