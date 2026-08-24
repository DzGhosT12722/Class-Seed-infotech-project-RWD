const user = JSON.parse(sessionStorage.getItem('user') || 'null');
const token = sessionStorage.getItem('token');

if (!user || !token) {
  window.location.href = 'login.html';
}

const itemsEl = document.getElementById('checkout-items');
const totalEl = document.getElementById('checkout-total');
const payBtn = document.getElementById('pay-btn');
const messageEl = document.getElementById('message');
const backBtn = document.getElementById('back-btn');

let cart = JSON.parse(localStorage.getItem('cart') || '[]');

function showError(text) {
  messageEl.textContent = text;
  messageEl.classList.add('show');
}

function render() {
  if (!Array.isArray(cart) || cart.length === 0) {
    itemsEl.innerHTML = '<div class="empty">Your cart is empty.</div>';
    totalEl.textContent = '$0.00';
    payBtn.disabled = true;
    return;
  }

  let total = 0;
  itemsEl.innerHTML = cart.map(item => {
    const price = Number(item.price) || 0;
    const qty = Number(item.qty) || 0;
    total += price * qty;
    return `<div class="item">
      <div>
        <div class="item-name">${escapeHtml(item.name)}</div>
        <div class="item-meta">$${price.toFixed(2)} × ${qty}</div>
      </div>
      <div class="item-price">$${(price * qty).toFixed(2)}</div>
    </div>`;
  }).join('');

  totalEl.textContent = `$${total.toFixed(2)}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}

payBtn.addEventListener('click', async () => {
  if (!cart.length) return;
  payBtn.disabled = true;
  payBtn.textContent = 'Opening Stripe…';
  messageEl.classList.remove('show');

  try {
    const response = await fetch('/api/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        items: cart.map(item => ({
          name: item.name,
          price: Number(item.price),
          quantity: Number(item.qty)
        }))
      })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not start payment.');
    if (!data.url) throw new Error('Stripe did not return a checkout URL.');

    window.location.href = data.url;
  } catch (error) {
    showError(error.message);
    payBtn.disabled = false;
    payBtn.textContent = 'Continue to Payment';
  }
});

backBtn.addEventListener('click', () => window.location.href = 'shop.html');
render();