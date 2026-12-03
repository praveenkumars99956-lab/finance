import { useEffect } from 'react'

const REVEAL_SELECTOR = [
  '.admin-content > *:not(.admin-breadcrumb):not(script):not(style)',
  '.agent-main > *:not(script):not(style)',
  '.admin-dashboard-stats > *',
  '.admin-dashboard-modules > *',
  '.daily-form-section',
  '.finance-form-card',
  '.settings-card',
  '.settings-group',
  '.loan-list-section',
  '.customer-profile-header',
  '.page-header',
  '.card, .stat-card, .summary-card, .metric-card'
].join(', ')

function markRevealElements(root) {
  if (!root) return []
  const nodes = Array.from(root.querySelectorAll(REVEAL_SELECTOR))
  const gridChildren = Array.from(root.querySelectorAll('.admin-dashboard-stats > *, .admin-dashboard-modules > *'))
  const all = Array.from(new Set([...nodes, ...gridChildren]))
  all.forEach((el, idx) => {
    if (el.classList.contains('scroll-reveal')) return
    if (el.getAttribute('aria-hidden') === 'true') return
    el.classList.add('scroll-reveal')
    const delay = Math.min((idx % 6) * 60, 300)
    el.style.setProperty('--reveal-delay', `${delay}ms`)
  })
  return all
}

export function useScrollReveal(containerRef, deps = []) {
  useEffect(() => {
    const root = containerRef?.current
    if (!root) return undefined

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    root.classList.add('reveal-ready')

    markRevealElements(root)

    if (reduceMotion || typeof IntersectionObserver === 'undefined') {
      root.querySelectorAll('.scroll-reveal').forEach((el) => el.classList.add('is-visible'))
      return () => root.classList.remove('reveal-ready')
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
    )

    const observeAll = () => {
      root.querySelectorAll('.scroll-reveal:not(.is-visible)').forEach((el) => observer.observe(el))
    }

    observeAll()

    const mutation = new MutationObserver(() => {
      markRevealElements(root)
      observeAll()
    })
    mutation.observe(root, { childList: true, subtree: true })

    return () => {
      mutation.disconnect()
      observer.disconnect()
      root.classList.remove('reveal-ready')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

export default useScrollReveal
