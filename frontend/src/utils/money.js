const LOCALE_BY_LANGUAGE = {
  en: 'en-IN',
  ta: 'ta-IN',
  hi: 'hi-IN',
  ml: 'ml-IN',
  kn: 'kn-IN',
  te: 'te-IN'
}

export function getLocale(language = 'en') {
  return LOCALE_BY_LANGUAGE[language] || 'en-IN'
}

export function formatMoney(value, language = 'en') {
  const locale = getLocale(language)

  return Number(value || 0).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
}
