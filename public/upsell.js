const checkoutButton = document.getElementById('vip-checkout')
const checkoutStatus = document.getElementById('offer-status')

checkoutButton?.addEventListener('click', async () => {
  checkoutButton.disabled = true
  checkoutStatus.textContent = 'Abrindo o checkout…'
  try {
    const response = await fetch('/api/cakto/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: checkoutButton.dataset.plan || 'vip_lifetime' }),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'O checkout está indisponível.')
    const checkout = new URL(result.url)
    if (checkout.origin !== 'https://pay.cakto.com.br' || !checkout.searchParams.has('callback')) {
      throw new Error('Não foi possível abrir o checkout seguro.')
    }
    window.location.assign(checkout.href)
  } catch (error) {
    checkoutStatus.textContent = error.message || 'Não foi possível abrir o checkout. Tente novamente.'
    checkoutButton.disabled = false
  }
})

window.addEventListener('pageshow', event => {
  if (!event.persisted || !checkoutButton || !checkoutStatus?.textContent.startsWith('Abrindo')) return
  checkoutButton.disabled = false
  checkoutStatus.textContent = ''
})
