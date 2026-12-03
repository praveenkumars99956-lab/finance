import { notify } from '../../utils/notify'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { getCurrentWorkspaceId } from '../../services/workspaces'
import { writeAuditLog } from '../../services/auditLog'
import { isValidPhone, normalizePhone } from '../../utils/phone'
import { createTenantAuthEmail } from '../../utils/tenantAuthEmail'
import { useMobileFormReveal } from '../../hooks/useMobileFormReveal'
import CustomSelect from '../../components/CustomSelect'

function Agents() {
  const navigate = useNavigate()
  const { t } = useTranslation()

  const [agents, setAgents] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [showForm, setShowForm] = useState(false)
  const [resetTarget, setResetTarget] = useState(null)
  const [resetPasswordValue, setResetPasswordValue] = useState('')
  const [resetConfirmPassword, setResetConfirmPassword] = useState('')
  const [resettingPassword, setResettingPassword] = useState(false)
  const formSectionRef = useRef(null)
  const revealForm = useMobileFormReveal(
    showForm,
    formSectionRef
  )
  const [loginEmails, setLoginEmails] = useState({})

  const [form, setForm] = useState({
    agent_id: '',
    full_name: '',
    phone: '',
    email: '',
    password: '',
    address: '',
    status: 'active'
  })

  useEffect(() => {
    loadAgents()
  }, [])

  // =========================================
  // LOAD AGENTS
  // =========================================

  async function loadAgents() {
    setLoading(true)

    const { data, error } = await supabase
      .from('agents')
      .select('*')
      .order('created_at', {
        ascending: false
      })

    if (error) {
      console.error('LOAD AGENTS ERROR:', error)

      notify(
        t('agentsLoadFailed', { message: error.message })
      )

      setLoading(false)
      return {}
    }

    setAgents(data || [])

    const byAgentId = await fetchAgentLoginEmails()
    setLoginEmails(byAgentId)
    setLoading(false)

    return byAgentId
  }

  // Resolve the real Supabase Auth login email for each agent. This is
  // additive: if the helper migration has not been applied yet, fall back
  // to the existing contact-email display instead of failing the page.
  async function fetchAgentLoginEmails() {
    const { data: loginRows, error: loginError } = await supabase
      .rpc('finance_agent_login_emails')

    if (loginError) {
      console.warn('AGENT LOGIN EMAIL LOOKUP:', loginError.message)
      return {}
    }

    const byAgentId = {}

    for (const row of loginRows || []) {
      byAgentId[row.agent_row_id] = row
    }

    return byAgentId
  }

  async function notifyCreatedAgent(response, loginRowsById) {
    const createdAgent = response?.agent || {}
    const contactEmail =
      response?.contact_email || createdAgent.email || ''
    const agentId = createdAgent.agent_id || '-'

    let loginEmail =
      response?.login_email ||
      response?.loginEmail ||
      loginRowsById?.[createdAgent.id]?.login_email ||
      ''

    if (!loginEmail && contactEmail) {
      try {
        const workspaceId = await getCurrentWorkspaceId()
        loginEmail = createTenantAuthEmail(
          contactEmail,
          workspaceId
        )
      } catch (error) {
        console.warn(
          'AGENT LOGIN ALIAS DERIVATION:',
          error?.message
        )
      }
    }

    if (!loginEmail) {
      notify(
        t('agentCreatedLoginEmailPending', { agentId })
      )
      return
    }

    notify(
      contactEmail
        ? t('agentCreatedWithLogin', {
            agentId,
            email: contactEmail,
            loginEmail
          })
        : t('agentCreatedWithLoginNoEmail', {
            agentId,
            loginEmail
          })
    )
  }

  // =========================================
  // HANDLE INPUT
  // =========================================

  const handleChange = (e) => {
    const { name, value } = e.target

    setForm((previous) => ({
      ...previous,
      [name]: name === 'phone' ? normalizePhone(value) : value
    }))
  }

  // =========================================
  // CLEAR FORM
  // =========================================

  const clearForm = () => {
    setEditingId(null)
    setShowForm(false)

    setForm({
      agent_id: '',
      full_name: '',
      phone: '',
      email: '',
      password: '',
      address: '',
      status: 'active'
    })
  }

  // Same interaction pattern as the Customers page: the header button opens
  // an empty form, while the form itself keeps one Create Agent & Login action.
  const openAddAgent = () => {
    clearForm()
    setShowForm(true)

    const isMobile =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 640px)').matches

    if (isMobile) {
      revealForm()
    } else {
      window.scrollTo({
        top: 0,
        behavior: 'smooth'
      })
    }
  }

  // =========================================
  // GET CURRENT ADMIN SESSION
  // =========================================

  const getCurrentSession = async () => {
    const {
      data,
      error
    } = await supabase.auth.getSession()

    if (error) {
      console.error(
        'SESSION ERROR:',
        error
      )

      return null
    }

    return data?.session || null
  }

  // =========================================
  // SAVE AGENT
  // =========================================

  const saveAgent = async (e) => {
    e.preventDefault()

    // -----------------------------------------
    // NAME VALIDATION
    // -----------------------------------------

    if (!form.full_name.trim()) {
      notify(t('enterAgentName'))
      return
    }

    // -----------------------------------------
    // PHONE VALIDATION
    // -----------------------------------------

    if (!isValidPhone(form.phone)) {
      notify(
        t('agentPhoneMustBeTenDigits')
      )

      return
    }

    // -----------------------------------------
    // EMAIL VALIDATION (optional contact email)
    // -----------------------------------------

    const emailValue = form.email.trim().toLowerCase()
    if (emailValue && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      notify(t('invalidEmailAddress'))
      return
    }

    // -----------------------------------------
    // PASSWORD VALIDATION
    // Only required when creating new agent
    // -----------------------------------------

    if (
      !editingId &&
      form.password.length < 6
    ) {
      notify(
        t('temporaryPasswordMinimumLength')
      )

      return
    }

    let createdAgentResponse = null

    setSaving(true)

    try {
      // =====================================
      // CHECK CURRENT LOGIN SESSION
      // =====================================

      const session =
        await getCurrentSession()

      if (!session) {
        notify(
          t('adminLoginSessionNotFound')
        )

        await supabase.auth.signOut({ scope: 'local' })

        navigate('/')

        return
      }

      const accessToken =
        session.access_token

      if (!accessToken) {
        notify(
          t('loginTokenNotFound')
        )

        await supabase.auth.signOut({ scope: 'local' })

        navigate('/')

        return
      }

      // =====================================
      // UPDATE EXISTING AGENT
      // =====================================

      if (editingId) {
        const {
          data: updatedAgent,
          error: updateError
        } = await supabase
          .from('agents')
          .update({
            full_name:
              form.full_name.trim(),

            phone:
              normalizePhone(form.phone),

            email:
              emailValue || null,

            address:
              form.address.trim(),

            status:
              form.status,

            updated_at:
              new Date().toISOString()
          })
          .eq(
            'id',
            editingId
          )
          .select('id')
          .single()

        if (updateError || !updatedAgent?.id) {
          console.error(
            'UPDATE AGENT ERROR:',
            updateError || 'Update returned no row'
          )

          throw new Error(
            t('agentUpdateFailed', {
              message: updateError?.message || 'no row updated'
            })
          )
        }

        notify(
          t('agentUpdatedSuccessfully')
        )
      }

      // =====================================
      // CREATE NEW AGENT
      // =====================================

      else {
        console.log(
          'Creating agent using secure Edge Function...'
        )

        // -------------------------------------
        // CALL EDGE FUNCTION
        // -------------------------------------

        const {
          data,
          error: functionError
        } =
          await supabase.functions.invoke(
            'create-agent',
            {
              headers: {
                Authorization:
                  `Bearer ${accessToken}`
              },

              body: {
                full_name:
                  form.full_name.trim(),

                phone:
                  normalizePhone(form.phone),

                email:
                  emailValue || null,

                password:
                  form.password,

                address:
                  form.address.trim(),

                status:
                  form.status
              }
            }
          )

        // -------------------------------------
        // FUNCTION ERROR
        // -------------------------------------

        if (functionError) {
          console.error(
            'CREATE AGENT FUNCTION ERROR:',
            functionError
          )

          let errorMessage =
            functionError.message ||
            t('unableCreateAgent')

          // Try to read detailed error
          // returned by the Edge Function.
          try {
            if (
              functionError.context &&
              typeof functionError.context.json ===
                'function'
            ) {
              const responseBody =
                await functionError.context.json()

              console.error(
                'FUNCTION RESPONSE:',
                responseBody
              )

              if (
                responseBody?.message
              ) {
                errorMessage =
                  responseBody.message
              }
            }
          } catch (responseError) {
            console.error(
              'ERROR READING FUNCTION RESPONSE:',
              responseError
            )
          }

          throw new Error(
            errorMessage
          )
        }

        console.log(
          'CREATE AGENT RESPONSE:',
          data
        )

        // -------------------------------------
        // EDGE FUNCTION RETURNED FAILURE
        // -------------------------------------

        if (!data?.success) {
          throw new Error(
            data?.message ||
            t('unableCreateAgentAccount')
          )
        }

        // -------------------------------------
        // SUCCESS
        // -------------------------------------

        // The account already exists at this point. Keep the response so the
        // login alias can be resolved after the list refresh; an older Edge
        // Function may omit login_email even though creation succeeded.
        createdAgentResponse = {
          ...data,
          contact_email:
            data.agent?.email ||
            emailValue ||
            ''
        }
      }

      // =====================================
      // REFRESH PAGE DATA
      // =====================================

      clearForm()

      const refreshedLoginEmails = await loadAgents()

      if (createdAgentResponse) {
        await notifyCreatedAgent(
          createdAgentResponse,
          refreshedLoginEmails
        )
      }
    } catch (error) {
      console.error(
        'SAVE AGENT ERROR:',
        error
      )

      notify(
        error?.message || t('agentSaveFailed')
      )
    } finally {
      setSaving(false)
    }
  }

  // =========================================
  // EDIT AGENT
  // =========================================

  const editAgent = (agent) => {
    setEditingId(
      agent.id
    )

    setShowForm(true)

    setForm({
      agent_id:
        agent.agent_id || '',

      full_name:
        agent.full_name || '',

      phone:
        normalizePhone(agent.phone),

      email:
        agent.email || '',

      password: '',

      address:
        agent.address || '',

      status:
        agent.status || 'active'
    })

    const isMobile =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 640px)').matches

    if (isMobile) {
      revealForm()
    } else {
      window.scrollTo({
        top: 0,
        behavior: 'smooth'
      })
    }
  }

  // =========================================
  // DELETE / DEACTIVATE AGENT
  // =========================================
  // RESET AGENT PASSWORD
  // =========================================

  const openResetPassword = (agent) => {
    setResetTarget(agent)
    setResetPasswordValue('')
    setResetConfirmPassword('')
  }

  const closeResetPassword = () => {
    if (resettingPassword) return
    setResetTarget(null)
    setResetPasswordValue('')
    setResetConfirmPassword('')
  }

  const submitResetPassword = async (e) => {
    e.preventDefault()

    if (!resetTarget) return

    if (resetPasswordValue.length < 6) {
      notify(t('temporaryPasswordMinimumLength'))
      return
    }

    if (resetPasswordValue !== resetConfirmPassword) {
      notify(t('passwordsDoNotMatch'))
      return
    }

    const session = await getCurrentSession()

    if (!session?.access_token) {
      notify(t('adminLoginSessionNotFound'))
      await supabase.auth.signOut({ scope: 'local' })
      navigate('/')
      return
    }

    setResettingPassword(true)

    try {
      const { data, error } = await supabase.functions.invoke(
        'reset-agent-password',
        {
          headers: {
            Authorization: `Bearer ${session.access_token}`
          },
          body: {
            agent_id: resetTarget.id,
            password: String(resetPasswordValue)
          }
        }
      )

      if (error) {
        let errorMessage = error.message || t('agentPasswordResetFailed')
        try {
          if (error.context && typeof error.context.json === 'function') {
            const responseBody = await error.context.json()
            if (responseBody?.message) errorMessage = responseBody.message
          }
        } catch {
          // Keep the original error message.
        }
        throw new Error(errorMessage)
      }

      if (!data?.success) {
        throw new Error(data?.message || t('agentPasswordResetFailed'))
      }

      await writeAuditLog({
        action: data?.login_created
          ? 'agent.login_created'
          : 'agent.password_reset',
        entityType: 'agent',
        entityId: resetTarget.id,
        details: {
          agentId: resetTarget.agent_id,
          loginEmail: data?.login_email || null
        }
      })

      await loadAgents()
      setResetTarget(null)
      setResetPasswordValue('')
      setResetConfirmPassword('')

      notify(
        data?.message ||
          (data?.login_created
            ? t('agentLoginCreatedSuccessfully')
            : t('agentPasswordResetSuccessfully'))
      )
    } catch (error) {
      console.error('RESET AGENT PASSWORD ERROR:', error)
      notify(error?.message || t('agentPasswordResetFailed'))
    } finally {
      setResettingPassword(false)
    }
  }

  // =========================================
  // DELETE AGENT
  // =========================================

  const deleteAgent = async (agent) => {
    const confirmed = window.confirm(
      t('confirmDeleteAgent', {
        agentName: agent.full_name || agent.agent_id || t('agent')
      })
    )

    if (!confirmed) return

    const session = await getCurrentSession()

    if (!session?.access_token) {
      notify(t('adminLoginSessionNotFound'))
      await supabase.auth.signOut({ scope: 'local' })
      navigate('/')
      return
    }

    setSaving(true)

    try {
      const { data, error } = await supabase.functions.invoke(
        'delete-agent',
        {
          headers: {
            Authorization: `Bearer ${session.access_token}`
          },
          body: { agent_id: agent.id }
        }
      )

      if (error) {
        let errorMessage =
          error.message || t('agentDeleteFailed', { message: '' })
        try {
          if (error.context && typeof error.context.json === 'function') {
            const responseBody = await error.context.json()
            if (responseBody?.message) errorMessage = responseBody.message
          }
        } catch {
          // Keep the original error message.
        }
        throw new Error(errorMessage)
      }

      if (!data?.success) {
        throw new Error(
          data?.message || t('agentDeleteFailed', { message: '' })
        )
      }

      if (editingId === agent.id) {
        clearForm()
      }

      await loadAgents()

      await writeAuditLog({
        action: 'agent.deleted',
        entityType: 'agent',
        entityId: agent.id,
        details: { agentId: agent.agent_id }
      })

      notify(t('agentDeletedSuccessfully'))
    } catch (error) {
      console.error('DELETE AGENT ERROR:', error)
      notify(error?.message || t('agentDeleteFailed', { message: '' }))
    } finally {
      setSaving(false)
    }
  }  // =========================================
  // SEARCH
  // =========================================

  const filteredAgents =
    agents.filter(
      (agent) => {
        const text = `
          ${agent.agent_id || ''}
          ${agent.full_name || ''}
          ${agent.phone || ''}
          ${agent.email || ''}
          ${agent.address || ''}
          ${agent.status || ''}
        `.toLowerCase()

        return text.includes(
          search
            .trim()
            .toLowerCase()
        )
      }
    )

  // =========================================
  // SUMMARY
  // =========================================

  const activeAgents =
    agents.filter(
      (agent) =>
        agent.status === 'active'
    ).length

  const inactiveAgents =
    agents.filter(
      (agent) =>
        agent.status === 'inactive'
    ).length

  const loginEnabledAgents =
    agents.filter(
      (agent) =>
        Boolean(
          agent.auth_user_id
        )
    ).length

  // =========================================
  // UI
  // =========================================

  return (
    <div className="customer-profile-page">

      {/* BACK */}

      <button
        className="back-button"
        onClick={() =>
          navigate('/admin')
        }
      >
        ← {t('adminDashboard')}
      </button>

      {/* HEADER */}

      <div className="customer-profile-header">

        <div>

          <p>
            {t('appName')}
          </p>

          <h1>
            {t('agents')}
          </h1>

          <span>
            {t('agentsDescription')}
          </span>

        </div>

        <button
          type="button"
          className="agents-add-button flex items-center gap-space-xs px-space-md py-space-sm rounded-DEFAULT bg-primary text-on-primary shadow-sm hover:bg-primary-container transition-colors font-label-lg text-label-lg border-0 cursor-pointer font-semibold"
          onClick={openAddAgent}
        >
          <span className="material-symbols-outlined text-[18px]">person_add</span>
          <span>{t('addAgent')}</span>
        </button>

      </div>

      {/* =====================================
          SUMMARY
      ====================================== */}

      <div className="daily-manage-summary">

        <div>
          <span>
            {t('totalAgents')}
          </span>

          <strong>
            {agents.length}
          </strong>
        </div>

        <div>
          <span>
            Active
          </span>

          <strong>
            {activeAgents}
          </strong>
        </div>

        <div>
          <span>
            Inactive
          </span>

          <strong>
            {inactiveAgents}
          </strong>
        </div>

        <div>
          <span>
            {t('loginEnabled')}
          </span>

          <strong>
            {loginEnabledAgents}
          </strong>
        </div>

      </div>

      {/* =====================================
          ADD / EDIT AGENT
      ====================================== */}

      {showForm && (

      <div
        ref={formSectionRef}
        className="agents-form-section daily-manage-section"
      >

        <h2>
          {
            editingId
              ? t('editAgent')
              : t('addAgent')
          }
        </h2>

        <form
          onSubmit={saveAgent}
          className="daily-payment-form"
        >

          {/* AGENT ID */}

          {editingId && (

            <div>

              <label>
                {t('agentIdLabel')}
              </label>

              <input
                type="text"
                value={
                  form.agent_id
                }
                disabled
              />

            </div>

          )}

          {/* AGENT NAME */}

          <div>

            <label>
              {t('agentName')} *
            </label>

            <input
              type="text"
              name="full_name"
              value={
                form.full_name
              }
              onChange={
                handleChange
              }
              placeholder={t('enterAgentName')}
              required
            />

          </div>

          {/* PHONE */}

          <div>

            <label>
              {t('phone')} *
            </label>

            <input
              type="tel"
              name="phone"
              value={
                form.phone
              }
              onChange={
                handleChange
              }
              placeholder={t('tenDigitPhoneNumber')}
              maxLength="10"
              inputMode="numeric"
              required
            />

          </div>

          {/* EMAIL */}

          <div>

            <label>
              {t('email')} ({t('optional')})
            </label>

            <input
              type="email"
              name="email"
              value={
                form.email
              }
              onChange={
                handleChange
              }
              placeholder={t('enterAgentEmail')}
            />

            <small
              style={{
                display: 'block',
                marginTop: '6px',
                color: '#64748b'
              }}
            >
              {editingId
                ? t('agentEmailChangeLoginNotice')
                : t('agentContactEmailHint')}
            </small>

          </div>

          {/* TEMPORARY PASSWORD */}

          {!editingId && (

            <div>

              <label>
                {t('temporaryPassword')} *
              </label>

              <input
                type="password"
                name="password"
                value={
                  form.password
                }
                onChange={
                  handleChange
                }
                placeholder={t('minimumSixCharacters')}
                minLength="6"
                autoComplete="new-password"
                required
              />

              <small
                style={{
                  display: 'block',
                  marginTop: '6px',
                  color: '#64748b'
                }}
              >
                {t('temporaryPasswordSecurityNotice')}
              </small>

            </div>

          )}

          {/* ADDRESS */}

          <div>

            <label>
              {t('address')}
            </label>

            <input
              type="text"
              name="address"
              value={
                form.address
              }
              onChange={
                handleChange
              }
              placeholder={t('enterAddress')}
            />

          </div>

          {/* STATUS */}

          <div>

            <label>
              {t('status')}
            </label>

            <CustomSelect
              value={form.status}
              onChange={(value) =>
                setForm((previous) => ({
                  ...previous,
                  status: value
                }))
              }
              ariaLabel={t('status')}
              options={[
                { value: 'active', label: t('active') },
                { value: 'inactive', label: t('inactive') }
              ]}
            />

          </div>

          {/* SAVE BUTTON */}

          <button
            type="submit"
            className="agents-submit-button record-payment-button"
            disabled={saving}
          >

            {
              saving
                ? t('saving')
                : editingId
                  ? t('updateAgent')
                  : t('createAgentAndLogin')
            }

          </button>

          {/* CANCEL / CLOSE FORM */}

          <button
            type="button"
            className="agents-cancel-button back-button"
            onClick={
              clearForm
            }
            disabled={
              saving
            }
          >
            {t('cancel')}
          </button>

        </form>

      </div>

      )}

      {/* =====================================
          {t('agentList').toUpperCase()}
      ====================================== */}

      <div className="daily-manage-section">

        <div className="payment-history-heading">

          <div>

            <h2>
              {t('agentList')}
            </h2>

            <p>
              {t('agentCount', { count: filteredAgents.length })}
            </p>

          </div>

          <input
            type="text"
            value={search}
            onChange={(e) =>
              setSearch(
                e.target.value
              )
            }
            placeholder={t('searchAgents')}
            style={{
              padding: '10px 12px',
              minWidth: '240px',
              border: '1px solid var(--fs-inline-border, #d7e0ec)',
              borderRadius: '8px'
            }}
          />

        </div>

        {/* LOADING */}

        {loading ? (

          <div className="no-payment-history">
            {t('loadingAgents')}
          </div>

        ) : filteredAgents.length ===
          0 ? (

          <div className="no-payment-history">
            {t('noAgentsFound')}
          </div>

        ) : (

          <div className="payment-table-wrapper">

            <table className="payment-history-table">

              <thead>

                <tr>

                  <th>
                    #
                  </th>

                  <th>
                    {t('agentIdLabel')}
                  </th>

                  <th>
                    {t('fullName')}
                  </th>

                  <th>
                    {t('phone')}
                  </th>

                  <th>
                    {t('email')}
                  </th>

                  <th>
                    {t('address')}
                  </th>

                  <th>
                    {t('login')}
                  </th>

                  <th>
                    {t('status')}
                  </th>

                  <th>
                    {t('actions')}
                  </th>

                </tr>

              </thead>

              <tbody>

                {
                  filteredAgents.map(
                    (
                      agent,
                      index
                    ) => (

                      <tr
                        key={
                          agent.id
                        }
                      >

                        <td>
                          {
                            index + 1
                          }
                        </td>

                        <td>

                          <strong>
                            {
                              agent.agent_id
                            }
                          </strong>

                        </td>

                        <td>
                          {
                            agent.full_name
                          }
                        </td>

                        <td>
                          {
                            agent.phone ||
                            '-'
                          }
                        </td>

                        <td>
                          <div>
                            {
                              agent.email ||
                              '-'
                            }
                          </div>

                          {/* REAL AUTH LOGIN EMAIL */}

                          {loginEmails[agent.id]?.login_email && (
                            <small
                              style={{
                                display: 'block',
                                marginTop: '4px',
                                color: '#475569'
                              }}
                            >
                              {t('loginEmail')}:{' '}
                              <strong>
                                {loginEmails[agent.id].login_email}
                              </strong>
                            </small>
                          )}

                          {/* ROLE / ACCOUNT MISMATCH */}

                          {agent.auth_user_id &&
                            loginEmails[agent.id] &&
                            !loginEmails[agent.id].login_email && (
                              <small
                                style={{
                                  display: 'block',
                                  marginTop: '4px',
                                  color: '#b42318'
                                }}
                              >
                                {t('agentLoginAccountMissing')}
                              </small>
                            )}

                          {agent.auth_user_id &&
                            loginEmails[agent.id]?.login_email &&
                            String(
                              loginEmails[agent.id].login_role || ''
                            ).trim().toLowerCase() !== 'agent' && (
                              <small
                                style={{
                                  display: 'block',
                                  marginTop: '4px',
                                  color: '#b42318'
                                }}
                              >
                                {t('agentLoginRoleMismatch', {
                                  role:
                                    loginEmails[agent.id].login_role ||
                                    t('notAssigned')
                                })}
                              </small>
                            )}
                        </td>

                        <td>
                          {
                            agent.address ||
                            '-'
                          }
                        </td>

                        {/* LOGIN STATUS */}

                        <td>

                          <span
                            className={
                              agent.auth_user_id
                                ? 'schedule-status schedule-paid'
                                : 'schedule-status schedule-pending'
                            }
                          >

                            {
                              agent.auth_user_id
                                ? t('enabled')
                                : t('notCreated')
                            }

                          </span>

                        </td>

                        {/* AGENT STATUS */}

                        <td>

                          <span
                            className={
                              agent.status ===
                              'active'
                                ? 'schedule-status schedule-paid'
                                : 'schedule-status schedule-pending'
                            }
                          >

                            {
                              agent.status ===
                              'active'
                                ? t('active')
                                : t('inactive')
                            }

                          </span>

                        </td>

                        {/* ACTIONS */}

                        <td>

                          <div
                            style={{
                              display:
                                'flex',
                              gap:
                                '8px',
                              flexWrap:
                                'wrap'
                            }}
                          >

                            <button
                              type="button"
                              className="record-payment-button"
                              onClick={() =>
                                editAgent(
                                  agent
                                )
                              }
                            >
                              {t('edit')}
                            </button>

                            <button
                              type="button"
                              className="record-payment-button"
                              onClick={() => openResetPassword(agent)}
                              disabled={saving || resettingPassword}
                            >
                              {t('resetPassword')}
                            </button>

                            <button
                              type="button"
                              className="record-payment-button table-delete-button"
                              aria-label={t('delete')}
                              onClick={() =>
                                deleteAgent(
                                  agent
                                )
                              }
                            >

                              {t('delete')}

                            </button>

                          </div>

                        </td>

                      </tr>

                    )
                  )
                }

              </tbody>

            </table>

          </div>

        )}

      </div>

      {resetTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 1000
          }}
          onClick={closeResetPassword}
        >
          <div
            className="finance-form-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-agent-password-title"
            style={{ width: '100%', maxWidth: '480px', margin: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="reset-agent-password-title" style={{ marginTop: 0 }}>{t('resetPassword')}</h3>
            <p style={{ color: '#64748b', marginBottom: '4px' }}>
              {t('enterNewAgentPassword', {
                agentName: resetTarget.full_name || resetTarget.agent_id || t('agent')
              })}
            </p>
            <p style={{ color: '#64748b', marginBottom: '16px', fontSize: '13px' }}>
              {resetTarget.agent_id || t('agent')}
              {resetTarget.email ? ` • ${resetTarget.email}` : ''}
            </p>

            <form onSubmit={submitResetPassword}>
              <div style={{ marginBottom: '12px' }}>
                <label htmlFor="reset-agent-new-password">{t('newPassword')}</label>
                <input
                  id="reset-agent-new-password"
                  type="password"
                  value={resetPasswordValue}
                  onChange={(e) => setResetPasswordValue(e.target.value)}
                  minLength={6}
                  required
                  autoFocus
                  disabled={resettingPassword}
                  autoComplete="new-password"
                />
                <small style={{ color: '#64748b' }}>{t('temporaryPasswordMinimumLength')}</small>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label htmlFor="reset-agent-confirm-password">{t('confirmNewPassword')}</label>
                <input
                  id="reset-agent-confirm-password"
                  type="password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  minLength={6}
                  required
                  disabled={resettingPassword}
                  autoComplete="new-password"
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="clear-button"
                  onClick={closeResetPassword}
                  disabled={resettingPassword}
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  className="save-button"
                  disabled={resettingPassword}
                >
                  {resettingPassword ? t('saving') : t('resetPassword')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  )
}

export default Agents
