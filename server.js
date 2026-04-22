require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.AVIATIONSTACK_API_KEY;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/flights', async (req, res) => {
  const { dep_iata, arr_iata } = req.query;

  if (!dep_iata || !arr_iata) {
    return res.status(400).json({ error: 'dep_iata and arr_iata are required' });
  }

  if (!API_KEY || API_KEY === 'your_api_key_here') {
    return res.status(500).json({ error: 'API key not configured. Add AVIATIONSTACK_API_KEY to .env' });
  }

  try {
    const url = `http://api.aviationstack.com/v1/flights?access_key=${API_KEY}&dep_iata=${dep_iata.toUpperCase()}&arr_iata=${arr_iata.toUpperCase()}&limit=100`;
    const response = await fetch(url);
    const data = await response.json();

    if (data.error) {
      return res.status(400).json({ error: data.error.message || 'AviationStack API error' });
    }

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch flight data' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
