import { BrowserQRCodeSvgWriter } from "@zxing/browser";

// Render locally, including the order capability in the URL fragment.
export function mountCheckoutPrintQr(heading: HTMLElement | null, browser = window) {
  if (!heading || heading.querySelector(".checkout-print-qr")) return;
  const doc = heading.ownerDocument;
  const panel = doc.createElement("div");
  panel.className = "checkout-print-qr";
  const caption = doc.createElement("span");
  const writer = new BrowserQRCodeSvgWriter();
  let lastUrl = "";
  const refresh = () => {
    const url = browser.location.href;
    if (url === lastUrl) return;
    try {
      // ZXing adds a four-module quiet zone. Explicit white prints even with CSS backgrounds off.
      const svg = writer.write(url, 0, 0);
      const background = doc.createElementNS("http://www.w3.org/2000/svg", "rect");
      background.setAttribute("width", "100%");
      background.setAttribute("height", "100%");
      background.setAttribute("fill", "#fff");
      svg.prepend(background);
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("shape-rendering", "crispEdges");
      caption.textContent = "Scan to open checkout";
      panel.replaceChildren(svg, caption);
      lastUrl = url;
    } catch {
      caption.textContent = "Checkout QR unavailable";
      panel.replaceChildren(caption);
      lastUrl = "";
    }
  };
  doc.body.classList.add("checkout-print-page");
  heading.classList.add("cart-page-title-with-print-qr");
  heading.appendChild(panel);
  refresh();
  browser.addEventListener("beforeprint", refresh);
}
