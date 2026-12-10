const form=document.getElementById('login');
const input=document.getElementById('secret');
const button=document.getElementById('login-button');
const feedback=document.getElementById('feedback');
form.addEventListener('submit',async event=>{
  event.preventDefault();button.disabled=true;feedback.textContent='';
  try{
    const response=await fetch('/operator/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({secret:input.value})});
    const body=await response.json();if(!response.ok)throw Error(body.error||'Não foi possível entrar.');
    location.replace('/operator');
  }catch(error){feedback.textContent=error.message;button.disabled=false;}
});
