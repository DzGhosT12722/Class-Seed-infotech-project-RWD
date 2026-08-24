const user = JSON.parse(sessionStorage.getItem('user') || 'null');
const token = sessionStorage.getItem('token');

// Keeps the authentication check intact
if (!user || !token) {
  window.location.href = 'login.html';
}

const itemsEl = document.getElementById('checkout-items');
const totalEl = document.getElementById('checkout-total');
const payBtn = document.getElementById('pay-btn');
const messageEl = document.getElementById('message');
const backBtn = document.getElementById('back-btn');

let cart = JSON.parse(localStorage.getItem('cart') || '[]');

// Retained for error handling
function showError(text) {
  messageEl.textContent = text;
  messageEl.style.color = 'red'; // Added styling for clarity
  messageEl.classList.add('show');
}

// Added to handle successful mock checkouts
function showSuccess(text) {
  messageEl.textContent = text;
  messageEl.style.color = 'green'; 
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
  payBtn.disabled = false; // Ensure button enables if cart has items
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}

// Updated Payment Button Logic for Mock Checkout
payBtn.addEventListener('click', () => {
  if (!cart.length) return;
  
  // 1. Lock the UI to prevent multiple clicks
  payBtn.disabled = true;
  payBtn.textContent = 'Processing Payment...';
  messageEl.classList.remove('show');

  // 2. Simulate network latency using setTimeout (2 seconds)
  setTimeout(() => {
    try {
      // 3. Mock the backend success process
      // Clear the cart from localStorage
      localStorage.removeItem('cart');
      
      // Empty the local cart array
      cart = [];
      
      // 4. Re-render the UI and show success feedback
      render();
      payBtn.textContent = 'Payment Successful!';
      showSuccess('Order placed successfully! This is a mock checkout.');
      
      // Optional: Redirect back to shop after a delay
      // setTimeout(() => window.location.href = 'shop.html', 3000);
      
    } catch (error) {
      showError('An error occurred during the mock checkout.');
      payBtn.disabled = false;
      payBtn.textContent = 'Continue to Payment';
    }
  }, 2000);
});

backBtn.addEventListener('click', () => window.location.href = 'shop.html');

// Initial render call
render();