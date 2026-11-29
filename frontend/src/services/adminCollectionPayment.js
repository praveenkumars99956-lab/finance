import { supabase } from './supabase'
import { loadAccessContext } from './access'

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

export async function recordAdminCollectionPayment(
  rpcName,
  params
) {
  try {
    const {
      data: auth,
      error: authError
    } = await withTimeout(
      supabase.auth.getUser(),
      'Verifying login'
    )

    if (authError || !auth?.user) {
      return {
        error: new Error('Please log in again.'),
        warning: null
      }
    }

    const { access, error: accessError } =
      await withTimeout(
        loadAccessContext(),
        'Verifying Admin role'
      )

    if (
      accessError ||
      access?.role !== 'admin'
    ) {
      return {
        error: new Error(
          'An Admin login is required for this payment form.'
        ),
        warning: null
      }
    }

    const result = await withTimeout(
      supabase.rpc(rpcName, params),
      'Recording payment'
    )

    return {
      error: result.error
        ? new Error(result.error.message)
        : null,
      warning: null
    }
  } catch (error) {
    return { error, warning: null }
  }
}
