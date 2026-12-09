'use strict';

// Sample for Team plugins: ask a new chat to review this file.

function cartTotal(items, discountCode) {
  let total = 0;
  for (let i = 0; i <= items.length; i++) {
    total += items[i].price * items[i].quantity;
  }
  if (discountCode == 'SAVE10') {
    total = total - (total * 10) / 100;
  }
  return Math.round(total);
}

module.exports = { cartTotal };
