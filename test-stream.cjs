const http = require('http');
http.get('http://localhost:3000/api/stream?command=logcat&device=all', (res) => {
  console.log('Status:', res.statusCode);
  console.log('Headers:', res.headers);
  res.on('data', (chunk) => console.log('Data:', chunk.toString()));
  res.on('end', () => console.log('End'));
}).on('error', (e) => console.error('Error:', e));
