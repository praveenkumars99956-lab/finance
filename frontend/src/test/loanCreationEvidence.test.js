import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  settings: null,
  settingsError: null,
  missingGeotaggingColumn: false,
  selectedColumns: null,
  auditCalls: [],
  insertPayload: null,
  insertError: null,
  uploadError: null,
  removedPaths: [],
  workspaceId: 'workspace-1',
  authUser: { id: 'admin-1' },
  authError: null,
  accessRole: 'admin',
  accessError: null,
  rpcName: null,
  rpcParams: null,
  rpcError: null
}))

vi.mock('../services/supabase', () => {
  const settingsQuery = {
    select: (columns) => {
      h.selectedColumns = columns
      return settingsQuery
    },
    order: () => settingsQuery,
    limit: () => settingsQuery,
    maybeSingle: () => {
      if (
        h.missingGeotaggingColumn &&
        h.selectedColumns?.includes('allow_photo_geotagging')
      ) {
        return Promise.resolve({
          data: null,
          error: {
            message:
              'column app_settings.allow_photo_geotagging does not exist'
          }
        })
      }

      return Promise.resolve({
        data: h.settings,
        error: h.settingsError
      })
    }
  }

  const evidenceQuery = {
    insert: (payload) => {
      h.insertPayload = payload
      return Promise.resolve({ error: h.insertError })
    }
  }

  const storageBucket = {
    upload: (path, file, options) => {
      h.uploadPath = path
      h.uploadFile = file
      h.uploadOptions = options
      return Promise.resolve({ error: h.uploadError })
    },
    remove: (paths) => {
      h.removedPaths = paths
      return Promise.resolve({ error: null })
    }
  }

  return {
    supabase: {
      auth: {
        getUser: () =>
          Promise.resolve({
            data: { user: h.authUser },
            error: h.authError
          })
      },
      from: (table) => {
        if (table === 'app_settings') return settingsQuery
        if (table === 'collection_evidence') return evidenceQuery
        throw new Error(`Unexpected table: ${table}`)
      },
      rpc: (name, params) => {
        h.rpcName = name
        h.rpcParams = params
        return Promise.resolve({ error: h.rpcError })
      },
      storage: {
        from: (bucket) => {
          if (bucket !== 'collection-proofs') {
            throw new Error(`Unexpected bucket: ${bucket}`)
          }
          return storageBucket
        }
      }
    }
  }
})

vi.mock('../services/workspaces', () => ({
  getCurrentWorkspaceId: () => Promise.resolve(h.workspaceId)
}))

vi.mock('../services/auditLog', () => ({
  writeAuditLog: (entry) => {
    h.auditCalls.push(entry)
    return Promise.resolve()
  }
}))

vi.mock('../services/access', () => ({
  loadAccessContext: () =>
    Promise.resolve({
      access: { role: h.accessRole },
      error: h.accessError
    })
}))

import { recordAdminCollectionPayment } from '../services/adminCollectionPayment'
import {
  getGpsRequestDecision,
  isGeoTaggedModule,
  readLoanCreationRequirements,
  saveLoanCreationEvidence,
  validateLoanCreationEvidence
} from '../services/loanCreationEvidence'

const t = (key) => key

beforeEach(() => {
  h.settings = null
  h.settingsError = null
  h.missingGeotaggingColumn = false
  h.selectedColumns = null
  h.auditCalls = []
  h.insertPayload = null
  h.insertError = null
  h.uploadError = null
  h.removedPaths = []
  h.workspaceId = 'workspace-1'
  h.authUser = { id: 'admin-1' }
  h.authError = null
  h.accessRole = 'admin'
  h.accessError = null
  h.rpcName = null
  h.rpcParams = null
  h.rpcError = null
})

describe('readLoanCreationRequirements', () => {
  it('defaults both requirements on when settings are unavailable', async () => {
    h.settingsError = { message: 'offline' }

    await expect(
      readLoanCreationRequirements()
    ).rejects.toEqual({ message: 'offline' })
  })

  it('reads the existing app_settings columns', async () => {
    h.settings = {
      require_gps: false,
      require_collection_proof: true
    }

    await expect(
      readLoanCreationRequirements()
    ).resolves.toEqual({
      geotaggingEnabled: true,
      gps: false,
      proof: true
    })
    expect(h.selectedColumns).toContain('allow_photo_geotagging')
  })

  it('reads the global geotagging toggle', async () => {
    h.settings = {
      allow_photo_geotagging: false,
      require_gps: true,
      require_collection_proof: true
    }

    await expect(
      readLoanCreationRequirements()
    ).resolves.toEqual({
      geotaggingEnabled: false,
      gps: true,
      proof: true
    })
  })

  it('falls back when the geotagging column has not been migrated', async () => {
    h.missingGeotaggingColumn = true
    h.settings = {
      require_gps: false,
      require_collection_proof: true
    }

    await expect(
      readLoanCreationRequirements()
    ).resolves.toEqual({
      geotaggingEnabled: true,
      gps: false,
      proof: true
    })
    expect(h.selectedColumns).not.toContain('allow_photo_geotagging')
  })
})

describe('geotagging scope', () => {
  it('allows only the four loan creation modules', () => {
    expect(isGeoTaggedModule('daily')).toBe(true)
    expect(isGeoTaggedModule('weekly')).toBe(true)
    expect(isGeoTaggedModule('monthly')).toBe(true)
    expect(isGeoTaggedModule('interest_only')).toBe(true)
    expect(isGeoTaggedModule('agent_collection')).toBe(false)
    expect(isGeoTaggedModule('admin_payment')).toBe(false)
  })
})

describe('getGpsRequestDecision', () => {
  it('blocks every module when the global toggle is off', () => {
    expect(
      getGpsRequestDecision({
        module: 'daily',
        requirements: {
          gps: true,
          geotaggingEnabled: false
        }
      })
    ).toBe('global_setting_disabled')
  })

  it('allows only scoped modules when the toggle is on', () => {
    expect(
      getGpsRequestDecision({
        module: 'weekly',
        requirements: { geotaggingEnabled: true }
      })
    ).toBe('allowed')
    expect(
      getGpsRequestDecision({
        module: 'admin_payment',
        requirements: { geotaggingEnabled: true }
      })
    ).toBe('module_out_of_scope')
    expect(
      getGpsRequestDecision({
        module: null,
        requirements: { geotaggingEnabled: true }
      })
    ).toBe('module_out_of_scope')
  })
})

describe('validateLoanCreationEvidence', () => {
  it('fails closed when requirements have not loaded', () => {
    expect(
      validateLoanCreationEvidence({
        location: null,
        file: null,
        requirements: null,
        gpsLoading: false,
        t
      })
    ).toBe('loanCreationGpsRequired')
  })

  it('requires a photo once GPS is captured', () => {
    expect(
      validateLoanCreationEvidence({
        location: { latitude: 1, longitude: 2 },
        file: null,
        requirements: { gps: true, proof: true },
        gpsLoading: false,
        t
      })
    ).toBe('loanCreationPhotoRequired')
  })

  it('passes when both requirements are satisfied', () => {
    expect(
      validateLoanCreationEvidence({
        location: { latitude: 1, longitude: 2 },
        file: { name: 'proof.jpg' },
        requirements: { gps: true, proof: true },
        gpsLoading: false,
        t
      })
    ).toBe('')
  })

  it('does not require evidence when both toggles are off', () => {
    expect(
      validateLoanCreationEvidence({
        location: null,
        file: null,
        requirements: { gps: false, proof: false },
        gpsLoading: false,
        t
      })
    ).toBe('')
  })

  it('blocks a GPS-required module when the global toggle is off', () => {
    expect(
      validateLoanCreationEvidence({
        location: { latitude: 1, longitude: 2 },
        file: { name: 'proof.jpg' },
        requirements: {
          gps: true,
          proof: true,
          geotaggingEnabled: false
        },
        gpsLoading: false,
        module: 'daily',
        t
      })
    ).toBe('gpsDisabledInSettings')
  })

  it('fails closed when settings are unavailable', () => {
    expect(
      validateLoanCreationEvidence({
        location: null,
        file: null,
        requirements: { settingsUnavailable: true },
        gpsLoading: false,
        module: 'weekly',
        t
      })
    ).toBe('loanCreationSettingsUnavailable')
  })

  it('reports pending GPS before other errors', () => {
    expect(
      validateLoanCreationEvidence({
        location: null,
        file: null,
        requirements: { settingsUnavailable: true },
        gpsLoading: true,
        module: 'daily',
        t
      })
    ).toBe('loanCreationGpsPending')
  })

  it('does not require GPS outside the four loan creation modules', () => {
    expect(
      validateLoanCreationEvidence({
        location: null,
        file: { name: 'proof.jpg' },
        requirements: { gps: true, proof: true },
        gpsLoading: false,
        module: 'agent_collection',
        t
      })
    ).toBe('')
  })
})

describe('saveLoanCreationEvidence', () => {
  const file = {
    name: 'proof.PNG',
    type: 'image/png',
    size: 12
  }

  it('uploads proof and inserts a payment-less evidence row', async () => {
    const result = await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: { latitude: 10.5, longitude: 20.5, accuracy: 8 },
      file,
      createdBy: 'admin-1'
    })

    expect(result.error).toBeNull()
    expect(h.insertPayload).toMatchObject({
      finance_record_id: 42,
      payment_id: null,
      agent_id: null,
      created_by: 'admin-1',
      latitude: 10.5,
      longitude: 20.5,
      gps_accuracy: 8,
      proof_file_name: 'proof.PNG'
    })
    expect(h.insertPayload.proof_file_path).toMatch(
      /^workspaces\/workspace-1\/finance-42\/loan-creation-admin-1-.+\.png$/
    )
  })

  it('stores GPS metadata and audits an embedded tag for a scoped module', async () => {
    await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: { latitude: 10.5, longitude: 20.5, accuracy: 8 },
      file,
      createdBy: 'admin-1',
      module: 'daily',
      geotaggingEnabled: true
    })

    expect(h.insertPayload).toMatchObject({
      latitude: 10.5,
      longitude: 20.5,
      gps_accuracy: 8
    })
    expect(h.auditCalls).toContainEqual(
      expect.objectContaining({
        action: 'geo_metadata_embedded',
        details: expect.objectContaining({
          module: 'daily',
          geotagging_enabled: true,
          gps_present: true
        })
      })
    )
    expect(JSON.stringify(h.auditCalls)).not.toContain('10.5')
  })

  it('omits GPS metadata when the global toggle is off', async () => {
    await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: { latitude: 10.5, longitude: 20.5, accuracy: 8 },
      file,
      createdBy: 'admin-1',
      module: 'monthly',
      geotaggingEnabled: false
    })

    expect(h.insertPayload).toMatchObject({
      latitude: null,
      longitude: null,
      gps_accuracy: null,
      proof_file_path: expect.any(String)
    })
    expect(h.auditCalls).toContainEqual(
      expect.objectContaining({
        action: 'geo_metadata_omitted',
        details: expect.objectContaining({
          module: 'monthly',
          geotagging_enabled: false,
          gps_present: false,
          photo_present: true
        })
      })
    )
  })

  it('omits GPS metadata outside the four scoped modules', async () => {
    await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: { latitude: 10.5, longitude: 20.5, accuracy: 8 },
      file,
      createdBy: 'admin-1',
      module: 'admin_payment',
      geotaggingEnabled: true
    })

    expect(h.insertPayload).toMatchObject({
      latitude: null,
      longitude: null,
      gps_accuracy: null
    })
  })

  it('does not write an empty evidence row when nothing was captured', async () => {
    const result = await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: null,
      file: null,
      createdBy: 'admin-1'
    })

    expect(result.error).toBeNull()
    expect(h.insertPayload).toBeNull()
  })

  it('removes the uploaded proof when the evidence insert fails', async () => {
    h.insertError = { message: 'insert failed' }

    const result = await saveLoanCreationEvidence({
      financeRecordId: 42,
      location: null,
      file,
      createdBy: 'admin-1'
    })

    expect(result.error).toEqual({ message: 'insert failed' })
    expect(h.removedPaths).toHaveLength(1)
    expect(h.removedPaths[0]).toBe(h.insertPayload.proof_file_path)
  })
})

describe('recordAdminCollectionPayment', () => {
  it('calls the payment RPC for an admin login', async () => {
    const params = { p_finance_record_id: 42 }

    const result = await recordAdminCollectionPayment(
      'record_daily_payment',
      params
    )

    expect(result.error).toBeNull()
    expect(result.warning).toBeNull()
    expect(h.rpcName).toBe('record_daily_payment')
    expect(h.rpcParams).toBe(params)
  })

  it('blocks non-admin payment forms without calling the RPC', async () => {
    h.accessRole = 'agent'

    const result = await recordAdminCollectionPayment(
      'record_daily_payment',
      {}
    )

    expect(result.error).toBeInstanceOf(Error)
    expect(result.error.message).toContain('Admin login')
    expect(h.rpcName).toBeNull()
  })
})
