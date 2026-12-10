// Visual review only. No WhatsApp imports, pairing, or restoration of saved sessions.
document.getElementById('wa-connect-form').addEventListener('submit',event=>event.preventDefault());
window.figurariaWhatsApp={
  async send(){throw Error('O envio ao WhatsApp está desativado nesta prévia visual. Você pode baixar a figurinha.');},
};
