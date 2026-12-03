import { notify } from '../../utils/notify'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { supabase } from '../../services/supabase'
import { getLocale } from '../../utils/money'

function AgentProfile() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()

  const [agent, setAgent] = useState(null)
  const [loginEmail, setLoginEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [changingPassword, setChangingPassword] = useState(false)

  useEffect(() => {
    loadAgentProfile()
  }, [])

  async function loadAgentProfile() {
    try {
      setLoading(true)

      const {
        data: { user },
        error: userError
      } = await supabase.auth.getUser()

      if (userError || !user) {
        notify(t('pleaseLoginAgain'))
        navigate('/')
        return
      }

      // The auth email is the tenant-specific alias the agent must use to
      // sign in. It is not the same as agents.email (the contact email).
      setLoginEmail(user.email || '')

      const {
        data: profile,
        error: profileError
      } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single()

      if (profileError) {
        console.error('Profile error:', profileError)
        notify(t('unableVerifyAgentLogin'))
        return
      }

      const role = String(profile?.role || '')
        .trim()
        .toLowerCase()

      if (role !== 'agent') {
        if (role === 'admin') {
          navigate('/admin')
        } else {
          await supabase.auth.signOut({ scope: 'local' })
          navigate('/')
        }

        return
      }

      const {
        data: agentData,
        error: agentError
      } = await supabase
        .from('agents')
        .select(`
          id,
          agent_id,
          full_name,
          phone,
          email,
          address,
          status,
          auth_user_id,
          created_at
        `)
        .eq('auth_user_id', user.id)
        .single()

      if (agentError) {
        console.error('Agent error:', agentError)
        notify(t('unableLoadAgentProfile'))
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/', { replace: true })
        return
      }

      if (!agentData) {
        notify(t('agentAccountNotFound'))
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/', { replace: true })
        return
      }

      if (
        String(agentData.status || '')
          .trim()
          .toLowerCase() !== 'active'
      ) {
        notify(t('agentAccountInactive'))
        await supabase.auth.signOut({ scope: 'local' })
        navigate('/', { replace: true })
        return
      }

      setAgent(agentData)
    } catch (error) {
      console.error('Agent profile error:', error)
      notify(error?.message || t('unableLoadAgentProfile'))
    } finally {
      setLoading(false)
    }
  }

  const handleLogout = async () => {
    await supabase.auth.signOut({ scope: 'local' })
    navigate('/')
  }

  const handleChangePassword = async (e) => {
    e.preventDefault()

    if (newPassword.length < 6) {
      notify(t('passwordChangeMinimumLength'))
      return
    }

    if (newPassword !== confirmPassword) {
      notify(t('passwordsDoNotMatch'))
      return
    }

    setChangingPassword(true)

    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword
      })

      if (error) {
        throw error
      }

      setNewPassword('')
      setConfirmPassword('')
      notify(t('passwordChangedSuccessfully'))
    } catch (error) {
      console.error('CHANGE PASSWORD ERROR:', error)
      notify(error?.message || t('passwordChangeFailed'))
    } finally {
      setChangingPassword(false)
    }
  }

  const formatDate = (value) => {
    if (!value) {
      return '-'
    }

    const locale = getLocale(i18n.resolvedLanguage)

    return new Date(value).toLocaleDateString(locale)
  }

  const pageStyle = {
    minHeight: '100vh',
    background: 'var(--fs-inline-soft, #f5f7fb)',
    padding: '24px'
  }

  const containerStyle = {
    maxWidth: '900px',
    margin: '0 auto'
  }

  const headerStyle = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '20px',
    flexWrap: 'wrap',
    marginBottom: '24px'
  }

  const cardStyle = {
    background: 'var(--fs-inline-card, #ffffff)',
    borderRadius: '16px',
    padding: '24px',
    boxShadow: '0 4px 15px rgba(0, 0, 0, 0.06)',
    marginBottom: '20px'
  }

  const profileCircleStyle = {
    width: '90px',
    height: '90px',
    borderRadius: '50%',
    background: 'var(--fs-inline-soft, #eef5ff)',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    fontSize: '34px',
    fontWeight: '700',
    margin: '0 auto 15px'
  }

  const gridStyle = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '15px',
    marginTop: '25px'
  }

  const detailStyle = {
    background: 'var(--fs-inline-soft, #f8fafc)',
    borderRadius: '10px',
    padding: '15px'
  }

  const labelStyle = {
    display: 'block',
    fontSize: '12px',
    marginBottom: '6px',
    opacity: 0.7
  }

  const buttonStyle = {
    border: 'none',
    borderRadius: '8px',
    padding: '11px 18px',
    cursor: 'pointer',
    fontWeight: '700'
  }

  if (loading) {
    return (
      <div className="customer-profile-page" style={pageStyle}>
        <div style={containerStyle}>
          <div style={cardStyle}>
            <h2>{t('appName')}</h2>
            <p>{t('loadingAgentProfile')}</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="customer-profile-page" style={pageStyle}>
      <div style={containerStyle}>

        {/* HEADER */}

        <div style={headerStyle}>
          <div>
            <p style={{ margin: 0 }}>
              {t('appName')}
            </p>

            <h1 style={{ margin: '5px 0' }}>
              {t('myProfile')}
            </h1>

            <span>
              {t('agentAccountInformation')}
            </span>
          </div>

          <button
            type="button"
            style={buttonStyle}
            onClick={() => navigate('/agent')}
          >
            ← {t('agentDashboard')}
          </button>
        </div>

        {/* PROFILE */}

        <div style={cardStyle}>
          <div style={{ textAlign: 'center' }}>
            <div style={profileCircleStyle}>
              {String(agent?.full_name || 'A')
                .charAt(0)
                .toUpperCase()}
            </div>

            <h2 style={{ marginBottom: '5px' }}>
              {agent?.full_name || t('agent')}
            </h2>

            <p>
              {agent?.agent_id || '-'}
            </p>

            <strong>
              {['active', 'inactive', 'closed'].includes(String(agent?.status).toLowerCase())
                ? t(String(agent.status).toLowerCase())
                : String(agent?.status || '-')}
            </strong>
          </div>

          <div style={gridStyle}>
            <div style={detailStyle}>
              <span style={labelStyle}>{t('fullName')}</span>
              <strong>{agent?.full_name || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('agentIdLabel')}</span>
              <strong>{agent?.agent_id || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('role')}</span>
              <strong>{t('agent')}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('phone')}</span>
              <strong>{agent?.phone || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('email')}</span>
              <strong>{agent?.email || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('loginEmail')}</span>
              <strong>{loginEmail || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('status')}</span>
              <strong>{['active', 'inactive', 'closed'].includes(String(agent?.status).toLowerCase())
                ? t(String(agent.status).toLowerCase())
                : agent?.status || '-'}</strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('login')}</span>
              <strong>
                {agent?.auth_user_id ? t('enabled') : t('notEnabled')}
              </strong>
            </div>

            <div style={detailStyle}>
              <span style={labelStyle}>{t('joined')}</span>
              <strong>{formatDate(agent?.created_at)}</strong>
            </div>
          </div>

          <div
            style={{
              ...detailStyle,
              marginTop: '15px'
            }}
          >
            <span style={labelStyle}>{t('address')}</span>
            <strong>
              {agent?.address || t('noAddressAdded')}
            </strong>
          </div>
        </div>

        {/* ACCOUNT ACCESS */}

        <div style={cardStyle}>
          <h3>{t('accountAccess')}</h3>

          <p>
            {t('agentSecureLoginDescription')}
          </p>

          <p>
            {t('agentIdLabel')}:{' '}
            <strong>{agent?.agent_id || '-'}</strong>
          </p>

          <p>
            {t('loginStatus')}:{' '}
            <strong>
              {agent?.auth_user_id ? t('enabled') : t('notEnabled')}
            </strong>
          </p>

          <p>
            {t('loginEmail')}:{' '}
            <strong>{loginEmail || '-'}</strong>
          </p>

          <p>
            <small style={{ color: '#64748b' }}>
              {t('loginEmailHint')}
            </small>
          </p>
        </div>

        {/* CHANGE PASSWORD */}

        <div style={cardStyle}>
          <h3>{t('changePassword')}</h3>
          <p style={{ color: '#64748b', marginTop: '4px' }}>
            {t('agentChangePasswordDescription')}
          </p>

          <form onSubmit={handleChangePassword} style={{ marginTop: '16px' }}>
            <div style={{ display: 'grid', gap: '12px', maxWidth: '420px' }}>
              <label style={{ display: 'grid', gap: '6px' }} htmlFor="agent-new-password">
                <span style={labelStyle}>{t('newPassword')}</span>
                <input
                  id="agent-new-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={6}
                  required
                  disabled={changingPassword}
                  autoComplete="new-password"
                />
                <small style={{ color: '#64748b' }}>{t('temporaryPasswordMinimumLength')}</small>
              </label>

              <label style={{ display: 'grid', gap: '6px' }} htmlFor="agent-confirm-password">
                <span style={labelStyle}>{t('confirmNewPassword')}</span>
                <input
                  id="agent-confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={6}
                  required
                  disabled={changingPassword}
                  autoComplete="new-password"
                />
              </label>

              <div>
                <button
                  type="submit"
                  style={buttonStyle}
                  disabled={changingPassword}
                >
                  {changingPassword ? t('saving') : t('changePassword')}
                </button>
              </div>
            </div>
          </form>
        </div>

        {/* BUTTONS */}

        <div
          style={{
            display: 'flex',
            gap: '12px',
            flexWrap: 'wrap'
          }}
        >
          <button
            type="button"
            style={buttonStyle}
            onClick={() => navigate('/agent')}
          >
            ← {t('dashboard')}
          </button>

          <button
            type="button"
            style={buttonStyle}
            onClick={handleLogout}
          >
            {t('logout')}
          </button>
        </div>

      </div>
    </div>
  )
}

export default AgentProfile