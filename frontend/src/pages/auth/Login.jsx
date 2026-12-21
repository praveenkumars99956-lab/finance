import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { resolveAccessForUser } from '../../services/access'
import { bootstrapAppSession } from '../../services/jwtSession'

function Login() {
  const navigate = useNavigate()
  const { t } = useTranslation()

  const [selectedRole, setSelectedRole] = useState('admin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [detectedRole, setDetectedRole] = useState('')
  const autoRoutingRef = useRef(false)

  useEffect(() => {
    let active = true

    const routeExistingSession = async () => {
      if (autoRoutingRef.current) return
      const { data: { user } } = await supabase.auth.getUser()
      if (!active || !user) return

      const { access, profile } = await resolveAccessForUser(user)
      if (!active) return

      if (access?.role === 'admin') {
        autoRoutingRef.current = true
        bootstrapAppSession().catch(() => {})
        navigate('/admin', { replace: true })
        return
      }

      if (access?.role === 'agent') {
        autoRoutingRef.current = true
        bootstrapAppSession().catch(() => {})
        navigate('/agent', { replace: true })
        return
      }

      // Authenticated via Google but not provisioned as admin yet.
      const provider = String(user.app_metadata?.provider || '')
      const hasAdminProfile = String(profile?.role || '').trim().toLowerCase() === 'admin'
      if (provider === 'google' || hasAdminProfile) {
        autoRoutingRef.current = true
        navigate('/admin/create', { replace: true })
      }
    }

    routeExistingSession().catch(() => {})

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return
      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user) {
        routeExistingSession().catch(() => {})
      }
    })

    return () => {
      active = false
      subscription?.unsubscribe()
    }
  }, [navigate])



  const handleLogin = async (event) => {
    event.preventDefault()

    if (loading) {
      return
    }

    setErrorMessage('')
    setDetectedRole('')

    const cleanEmail = email.trim().toLowerCase()

    if (!cleanEmail) {
      setErrorMessage('enterEmail')
      return
    }

    if (!password) {
      setErrorMessage('enterPassword')
      return
    }

    setLoading(true)

    try {
      // =========================================
      // SIGN IN
      // =========================================

      const {
        data: loginData,
        error: loginError
      } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password
      })

      if (loginError) {
        console.error(
          'LOGIN ERROR:',
          loginError
        )

        setErrorMessage(
          loginError.message ||
          'invalidEmailOrPassword'
        )

        return
      }

      const user = loginData?.user

      if (!user?.id) {
        await supabase.auth.signOut({ scope: 'local' })

        setErrorMessage(
          'unableIdentifyUser'
        )

        return
      }

      // =========================================
      // GET PROFILE / AUTHORITATIVE ROLE
      // =========================================

      // The route guard resolves access the same way. In particular, a
      // fail-closed current_user_role() ('client') is honoured here instead of
      // letting a stale profiles.role grant a login that the database denies
      // on the first query.
      const {
        profile,
        access,
        error: accessError
      } = await resolveAccessForUser(user)

      if (accessError) {
        console.error(
          'PROFILE ERROR:',
          accessError
        )

        await supabase.auth.signOut({ scope: 'local' })

        setErrorMessage(
          'userProfileNotFound'
        )

        return
      }

      if (!profile) {
        await supabase.auth.signOut({ scope: 'local' })

        setErrorMessage(
          'userProfileNotFound'
        )

        return
      }

      const profileRole = String(
        profile.role || ''
      )
        .trim()
        .toLowerCase()

      // Email bindings override a stale profile role only when the server
      // role is unavailable. A conflict is denied rather than silently merged.
      if (access.conflict && access.role !== profileRole) {
        setDetectedRole(access.role)
        setErrorMessage('accountRoleMismatchRole')
        await supabase.auth.signOut({ scope: 'local' })
        return
      }

      // resolveAccess already folds the profile role in as a fallback, so the
      // resolved role is authoritative (null when the server said 'client').
      const role = access.role

      // The selector expresses login intent; the verified role authorizes access.
      if (role !== selectedRole) {
        // Tell the user what the account actually is. Without this, an agent
        // signing in with an admin/agent account (same contact email,
        // different auth user) only sees a generic mismatch.
        setDetectedRole(role)
        setErrorMessage(
          ['admin', 'agent'].includes(role)
            ? 'accountRoleMismatchRole'
            : 'accountRoleMismatch'
        )
        await supabase.auth.signOut({ scope: 'local' })
        return
      }

      // Exchange the verified Supabase session for short-lived app JWTs. The
      // exchange is optional: a Supabase-only deployment keeps working when
      // VITE_API_URL is empty.
      bootstrapAppSession().catch((error) => {
        console.warn('[auth] app token exchange unavailable:', error?.message)
      })

      // =========================================
      // ADMIN LOGIN
      // =========================================

      if (role === 'admin') {
        navigate(
          '/admin',
          {
            replace: true
          }
        )

        return
      }

      // =========================================
      // AGENT LOGIN
      // =========================================

      if (role === 'agent') {
        // Confirm this Auth user is linked
        // to an active Agent record.

        const {
          data: agent,
          error: agentError
        } = await supabase
          .from('agents')
          .select(`
            id,
            agent_id,
            full_name,
            status,
            auth_user_id
          `)
          .eq(
            'auth_user_id',
            user.id
          )
          .single()

        if (agentError) {
          console.error(
            'AGENT LOGIN ERROR:',
            agentError
          )

          await supabase.auth.signOut({ scope: 'local' })

          setErrorMessage(
            'agentAccountNotLinked'
          )

          return
        }

        if (!agent) {
          await supabase.auth.signOut({ scope: 'local' })

          setErrorMessage(
            'agentAccountNotFound'
          )

          return
        }

        if (
          String(agent.status || '')
            .trim()
            .toLowerCase() !== 'active'
        ) {
          await supabase.auth.signOut({ scope: 'local' })

          setErrorMessage(
            'agentAccountInactive'
          )

          return
        }

        navigate(
          '/agent',
          {
            replace: true
          }
        )

        return
      }

      // =========================================
      // UNKNOWN ROLE
      // =========================================

      await supabase.auth.signOut({ scope: 'local' })

      setErrorMessage(
        'invalidFinanceRole'
      )
    } catch (error) {
      console.error(
        'LOGIN UNEXPECTED ERROR:',
        error
      )

      await supabase.auth.signOut({ scope: 'local' })

      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'unableLoginTryAgain'
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-page">

      <div className="login-card">

        <div className="login-brand">
          <span className="login-brand-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path d="M5 20V5.8c0-.45.35-.8.8-.8h12.4c.45 0 .8.35.8.8V20M3 20h18M9 9h2m2 0h2m-6 4h2m2 0h2m-6 7v-3h4v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <h1>
            {t('appName')}
          </h1>

          <p>
            {t('collectionManagementSystem')}
          </p>
        </div>

        <div role="group" aria-label={t('loginType')} className="login-role-switch">
          {['admin', 'agent'].map((role) => (
            <div key={role} className="login-role-option">
              <button
                type="button"
                className="login-role-button"
                disabled={loading}
                aria-pressed={selectedRole === role}
                onClick={() => { setSelectedRole(role); setErrorMessage(''); setPassword('') }}
              >
                {t(role)}
              </button>
            </div>
          ))}
        </div>
        <p className="login-context">
          {t('signInToDashboard', { role: t(selectedRole) })}
        </p>

        <form
          onSubmit={handleLogin}
          className="login-form"
        >

          <div className="form-group">
            <label htmlFor="login-email">
              {t('email')}
            </label>

            <input
              id="login-email"
              disabled={loading}
              type="email"
              value={email}
              onChange={(event) =>
                setEmail(
                  event.target.value
                )
              }
              placeholder={t('enterEmailPlaceholder')}
              autoComplete="email"
              required
            />
            <small className="tenant-login-hint">
              {t('tenantLoginHint')}
            </small>
          </div>

          <div className="form-group">
            <div className="login-password-label">
              <label htmlFor="login-password">
                {t('password')}
              </label>
              <button
                type="button"
                className="forgot-password-link"
                disabled={loading}
                onClick={() => navigate('/forgot-password', { state: { email } })}
              >
                {t('forgotPassword')}
              </button>
            </div>

            <input
              id="login-password"
              disabled={loading}
              type="password"
              value={password}
              onChange={(event) =>
                setPassword(
                  event.target.value
                )
              }
              placeholder={t('enterPasswordPlaceholder')}
              autoComplete="current-password"
              required
            />
          </div>

          {
            errorMessage && (
              <div
                style={{
                  marginTop: '12px',
                  marginBottom: '12px',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  background: 'var(--fs-inline-danger-bg, #fff2f2)',
                  color: 'var(--fs-inline-danger, #b42318)'
                }}
              >
                {t(errorMessage, {
                  defaultValue: errorMessage,
                  role: t(selectedRole),
                  detectedRole: detectedRole ? t(detectedRole) : t('notAssigned')
                })}
              </div>
            )
          }

          <button
            type="submit"
            disabled={loading}
            className="login-button"
          >
            {
              loading
                ? t('loggingIn')
                : t('loginAsRole', { role: t(selectedRole) })
            }
          </button>

        </form>

        <button
          type="button"
          className="admin-create-button"
          disabled={loading}
          onClick={() => navigate('/admin/create')}
        >
          {t('adminCreate')}
        </button>

      </div>

      <footer className="login-footer">
        <span>{t('collectionManagementSystem')}</span>
        <span className="login-footer-divider" aria-hidden="true" />
        <span>{t('financeManagementSystem')}</span>
      </footer>

    </div>
  )
}

export default Login