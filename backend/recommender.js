const db = require('./db');
const scheduler = require('./scheduler');

/**
 * Symptom-to-specialty knowledge base.
 * Each entry maps keywords/phrases to a medical specialty.
 */
const SYMPTOM_MAP = [
  {
    specialty: 'Cardiology',
    keywords: [
      'chest pain', 'heart', 'palpitation', 'blood pressure', 'hypertension',
      'shortness of breath', 'breathless', 'cardiac', 'heartbeat', 'arrhythmia',
      'cholesterol', 'angina', 'dizziness heart'
    ]
  },
  {
    specialty: 'Dermatology',
    keywords: [
      'skin', 'rash', 'acne', 'itching', 'eczema', 'hair loss', 'dermatitis',
      'psoriasis', 'mole', 'wart', 'fungal', 'allergy skin', 'hives', 'sunburn'
    ]
  },
  {
    specialty: 'Pediatrics',
    keywords: [
      'child', 'baby', 'infant', 'pediatric', 'kid', 'toddler', 'vaccination',
      'growth', 'newborn', 'teenager child', 'school age'
    ]
  },
  {
    specialty: 'Orthopedics',
    keywords: [
      'joint', 'bone', 'fracture', 'back pain', 'knee', 'shoulder', 'sprain',
      'arthritis', 'spine', 'muscle pain', 'sports injury', 'hip', 'ankle', 'neck pain'
    ]
  },
  {
    specialty: 'Neurology',
    keywords: [
      'headache', 'migraine', 'seizure', 'numbness', 'stroke', 'memory',
      'nerve', 'tremor', 'paralysis', 'epilepsy', 'brain', 'dizziness vertigo'
    ]
  },
  {
    specialty: 'ENT',
    keywords: [
      'ear', 'nose', 'throat', 'sinus', 'hearing', 'tonsil', 'snoring',
      'voice', 'nasal', 'sore throat', 'cold persistent', 'tinnitus'
    ]
  },
  {
    specialty: 'Psychiatry',
    keywords: [
      'anxiety', 'depression', 'stress', 'mental', 'sleep disorder', 'insomnia',
      'panic', 'mood', 'psychiatric', 'trauma', 'phobia', 'bipolar', 'ocd'
    ]
  },
  {
    specialty: 'General Physician',
    keywords: [
      'fever', 'cold', 'flu', 'cough', 'fatigue', 'general checkup', 'weakness',
      'body ache', 'checkup', 'routine', 'general health', 'stomach ache mild'
    ]
  }
];

const COMMON_SYMPTOMS = [
  'Chest pain', 'Headache', 'Skin rash', 'Back pain', 'Fever & cough',
  'Anxiety / stress', 'Joint pain', 'Ear / throat pain', 'Child illness', 'General checkup'
];

function normalize(text) {
  return String(text || '').toLowerCase().trim();
}

/**
 * Analyze free-text symptoms and return specialty match scores (0–100).
 */
function analyzeSymptoms(symptomsText) {
  const text = normalize(symptomsText);
  if (!text) return { matches: [], primarySpecialty: 'General Physician', confidence: 0 };

  const matches = [];

  for (const entry of SYMPTOM_MAP) {
    let hitCount = 0;
    const matchedKeywords = [];

    for (const kw of entry.keywords) {
      if (text.includes(kw)) {
        hitCount++;
        matchedKeywords.push(kw);
      }
    }

    if (hitCount > 0) {
      const score = Math.min(100, 40 + hitCount * 20);
      matches.push({ specialty: entry.specialty, score, matchedKeywords });
    }
  }

  matches.sort((a, b) => b.score - a.score);

  if (!matches.length) {
    return {
      matches: [{ specialty: 'General Physician', score: 30, matchedKeywords: [] }],
      primarySpecialty: 'General Physician',
      confidence: 30,
      fallback: true
    };
  }

  return {
    matches,
    primarySpecialty: matches[0].specialty,
    confidence: matches[0].score,
    fallback: false
  };
}

function buildExplanation(analysis, doctor, scoreBreakdown) {
  const parts = [];

  if (analysis.fallback) {
    parts.push('No exact specialty match — showing general physicians and top-rated doctors.');
  } else {
    parts.push(`Symptoms suggest ${analysis.primarySpecialty}.`);
  }

  if (scoreBreakdown.rating > 0) {
    parts.push(`Rated ${scoreBreakdown.avgRating.toFixed(1)}/5 by patients.`);
  }

  if (scoreBreakdown.nextSlot) {
    parts.push(`Next available: ${scoreBreakdown.nextSlot.date} at ${scoreBreakdown.nextSlot.time.slice(0, 5)}.`);
  }

  return parts.join(' ');
}

/**
 * Score and rank doctors for the given symptoms.
 */
async function recommendDoctors(symptomsText, { urgent = false, limit = 5 } = {}) {
  const analysis = analyzeSymptoms(symptomsText);
  const targetSpecialties = analysis.matches.map(m => m.specialty);

  let doctors = await db.query(
    'SELECT * FROM users WHERE role = "doctor" AND approved = 1'
  );

  if (!doctors.length) {
    return { analysis, recommendations: [], message: 'No doctors available.' };
  }

  const fromDate = new Date().toISOString().slice(0, 10);
  const scored = [];

  for (const doc of doctors) {
    const specialtyEntry = analysis.matches.find(m => m.specialty === doc.specialty);
    const specialtyScore = specialtyEntry ? specialtyEntry.score : (analysis.fallback ? 20 : 5);

    const ratingRows = await db.query(
      'SELECT AVG(rating) as avg_rating, COUNT(*) as total FROM reviews WHERE doctor_id = ?',
      [doc.id]
    );
    const avgRating = Number(ratingRows[0]?.avg_rating) || 0;
    const totalReviews = Number(ratingRows[0]?.total) || 0;
    const ratingScore = avgRating * 20;

    const next = await scheduler.findNearestAvailable(doc.id, fromDate);
    let availabilityScore = 0;
    let nextSlot = null;

    if (next) {
      const daysAway = Math.max(0, Math.floor(
        (new Date(next.date + 'T00:00:00') - new Date(fromDate + 'T00:00:00')) / 86400000
      ));
      availabilityScore = Math.max(10, 100 - daysAway * 12);
      nextSlot = { date: next.date, time: next.slot.time, dayName: new Date(next.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' }) };
    }

    const waitRows = await db.query(
      'SELECT COUNT(*) as c FROM waitlist WHERE doctor_id = ?',
      [doc.id]
    );
    const waitlistLoad = Number(waitRows[0]?.c) || 0;
    const loadScore = Math.max(0, 100 - waitlistLoad * 15);

    const totalScore =
      specialtyScore * 0.40 +
      ratingScore * 0.25 +
      availabilityScore * 0.25 +
      loadScore * 0.10;

    const scoreBreakdown = {
      specialtyScore: Math.round(specialtyScore),
      ratingScore: Math.round(ratingScore),
      availabilityScore: Math.round(availabilityScore),
      loadScore: Math.round(loadScore),
      totalScore: Math.round(totalScore * 10) / 10,
      avgRating,
      totalReviews,
      nextSlot,
      waitlistLoad
    };

    scored.push({
      doctor: {
        id: doc.id,
        name: doc.name,
        specialty: doc.specialty,
        phone: doc.phone,
        email: doc.email
      },
      score: scoreBreakdown.totalScore,
      scoreBreakdown,
      explanation: buildExplanation(analysis, doc, scoreBreakdown),
      matchedKeywords: specialtyEntry?.matchedKeywords || []
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aSpec = targetSpecialties.indexOf(a.doctor.specialty);
    const bSpec = targetSpecialties.indexOf(b.doctor.specialty);
    if (aSpec !== -1 && bSpec === -1) return -1;
    if (bSpec !== -1 && aSpec === -1) return 1;
    return 0;
  });

  const recommendations = scored.slice(0, limit).map((r, i) => ({
    rank: i + 1,
    ...r,
    urgentNote: urgent ? 'Marked urgent — you will receive priority in the waitlist if the slot is full.' : null
  }));

  return {
    analysis: {
      primarySpecialty: analysis.primarySpecialty,
      confidence: analysis.confidence,
      matchedSpecialties: analysis.matches.map(m => ({ specialty: m.specialty, score: m.score, keywords: m.matchedKeywords })),
      fallback: analysis.fallback || false
    },
    recommendations,
    algorithm: {
      name: 'Weighted Multi-Factor Doctor Recommendation',
      weights: { specialtyMatch: '40%', patientRating: '25%', availability: '25%', waitlistLoad: '10%' },
      description: 'Symptoms are mapped to specialties via keyword analysis, then doctors are ranked by a weighted score.'
    }
  };
}

module.exports = { analyzeSymptoms, recommendDoctors, SYMPTOM_MAP, COMMON_SYMPTOMS };
