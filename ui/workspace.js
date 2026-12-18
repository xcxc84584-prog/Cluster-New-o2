(() => {
  const output = document.getElementById('profile');
  const logout = document.getElementById('logout');
  const api = action => fetch('/api/v1/auth/'+action,{
    method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'
  });
  api('session').then(async response => {
    if (response.status === 401) return location.replace('/signin');
    if (!response.ok) throw Error('unavailable');
    const {output:account} = await response.json();
    output.textContent = '雲端帳號 / Cloud account: '+account.name;
    logout.disabled = false;
  }).catch(() => { output.textContent = '目前無法確認 Session，請重新整理。'; });
  logout.onclick = async () => {
    logout.disabled = true;
    try {
      const response = await api('logout');
      if (!response.ok) throw Error('unavailable');
      location.replace('/signin');
    } catch {
      output.textContent = '登出尚未確認，請重試。';
      logout.disabled = false;
    }
  };
})();
