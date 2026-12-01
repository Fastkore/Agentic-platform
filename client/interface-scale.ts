export function interfaceScale(element: Element) {
  return Number(getComputedStyle(element).getPropertyValue('--interface-scale')) || 1;
}

export function visibleBottom(element: Element) {
  const viewport = window.visualViewport;
  return element.closest('[data-phone]') && viewport?.scale === 1 ? viewport.offsetTop + viewport.height : innerHeight;
}
