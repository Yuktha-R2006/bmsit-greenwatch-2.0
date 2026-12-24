import { GoogleGenAI } from '@google/genai';
import { IMAGE_CATEGORY_LABELS } from './gridfs.ts';

export const GEMINI_VISION_MODEL = 'gemini-3.5-flash-lite';

export interface VisionInputImage {
  category: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  buffer: Buffer;
  originalName: string;
}

export interface TreeVisionContext {
  treeCode: string;
  commonName: string;
  scientificName: string;
  zoneName?: string | null;
  currentGirthCm?: number | null;
  currentHeightM?: number | null;
  currentCanopyM?: number | null;
  currentStatus?: string | null;
}

export type HealthFactorKey =
  | 'leaf_health'
  | 'branch_health'
  | 'crown_canopy_health'
  | 'trunk_bark_health'
  | 'root_zone_health'
  | 'pest_disease_indicators'
  | 'soil_surrounding_conditions'
  | 'overall_tree_structure';

export type FactorSeverity = 'None' | 'Low' | 'Moderate' | 'High' | 'Critical' | 'Not Assessed';

export interface HealthAssessmentFactor {
  key: HealthFactorKey;
  name: string;
  assessed: boolean;
  estimatedConditionPercent: number | null;
  conditionCategory: string;
  observedSymptoms: string[];
  possibleCauses: string[];
  severity: FactorSeverity;
  confidenceLevel: 'Low' | 'Moderate' | 'High';
  explanation: string;
}

export interface DetectedHealthIssue {
  issue: string;
  factor: string;
  severity: 'Low' | 'Moderate' | 'High' | 'Critical';
  possibleCause: string;
}

export interface AITreeHealthReport {
  isSufficientForAssessment: boolean;
  assessmentOutcome: 'assessed' | 'inconclusive';
  inconclusiveReason: string | null;
  overallHealthScore: number | null; // 0-5 integer when assessed, null when inconclusive
  healthCategory:
    | 'Excellent'
    | 'Good'
    | 'Fair'
    | 'Poor'
    | 'Critical'
    | 'Dead / Removed'
    | 'Inconclusive';
  confidenceLevel: 'Low' | 'Moderate' | 'High';
  confidenceRationale: string;
  summary: string;
  observationsByPart: {
    fullTree: string;
    leaves: string;
    branchesAndCrown: string;
    trunkAndBark: string;
    baseAndRoots: string;
    generalCondition: string;
  };
  observedSymptoms: string[];
  possibleCauses: string[];
  riskIndicators: string[];
  recommendedActions: string[];
  inspectionRequirements: string[];
  imageQualityNotes: string;
  analysisLimitations: string[];
  requestedAdditionalPhotos: string[];
  assessmentFactors: HealthAssessmentFactor[];
  unassessedFactors: string[];
  detectedIssues: DetectedHealthIssue[];
  plantIdentification: {
    detectedCommonName: string;
    detectedScientificName: string;
    confidenceLevel: 'Low' | 'Moderate' | 'High';
    matchesRecordedSpecies: boolean | null;
    notes: string;
  };
  estimatedDendrometry: EstimatedDendrometry;
  majorPossibleDiseases: Array<{
    diseaseName: string;
    likelihood: 'Low' | 'Moderate' | 'High';
    symptoms: string[];
    causes: string[];
    careGuidance: string;
  }>;
  overallSolutionConclusion: string;
}

export interface EstimatedDendrometry {
  girthCm: number | null;
  diameterCm: number | null;
  heightM: number | null;
  canopySpreadM: number | null;
  confidenceLevel: 'Low' | 'Moderate' | 'High';
  estimationBasis: string;
  limitations: string;
}

export const HEALTH_FACTOR_DEFINITIONS: ReadonlyArray<{
  key: HealthFactorKey;
  name: string;
  scope: string;
}> = [
  {
    key: 'leaf_health',
    name: 'Leaf Health',
    scope: 'Yellowing, browning, leaf spots, holes, wilting, discoloration and insect damage',
  },
  {
    key: 'branch_health',
    name: 'Branch Health',
    scope: 'Broken branches, dry branches, deadwood and branch dieback',
  },
  {
    key: 'crown_canopy_health',
    name: 'Crown/Canopy Health',
    scope: 'Canopy density, foliage distribution, sparse growth and visible abnormalities',
  },
  {
    key: 'trunk_bark_health',
    name: 'Trunk and Bark Health',
    scope: 'Cracks, wounds, peeling bark, fungal growth and visible decay indicators',
  },
  {
    key: 'root_zone_health',
    name: 'Root-Zone Health',
    scope: 'Exposed roots, visible root damage, soil erosion and fungal growth around the base',
  },
  {
    key: 'pest_disease_indicators',
    name: 'Pest and Disease Indicators',
    scope: 'Visible pest activity, fungal symptoms, possible infections and other abnormalities',
  },
  {
    key: 'soil_surrounding_conditions',
    name: 'Soil and Surrounding Conditions',
    scope: 'Visible soil dryness, waterlogging, compaction indicators and environmental stress',
  },
  {
    key: 'overall_tree_structure',
    name: 'Overall Tree Structure',
    scope: 'Leaning, visible structural damage, unstable-looking branches and physical abnormalities',
  },
];

const SCORE_TO_CATEGORY: Record<number, AITreeHealthReport['healthCategory']> = {
  5: 'Excellent',
  4: 'Good',
  3: 'Fair',
  2: 'Poor',
  1: 'Critical',
  0: 'Dead / Removed',
};

const REPORT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    isSufficientForAssessment: {
      type: 'boolean',
      description: 'True only if the photographs provide enough visual evidence of the tree to assign a 0-5 health score.',
    },
    assessmentOutcome: {
      type: 'string',
      enum: ['assessed', 'inconclusive'],
    },
    inconclusiveReason: {
      type: ['string', 'null'],
      description: 'If inconclusive, explain clearly why the images are insufficient, blurry, dark, or do not clearly show a tree.',
    },
    overallHealthScore: {
      type: ['integer', 'null'],
      minimum: 0,
      maximum: 5,
      description: 'BMSIT health score 0-5 when assessed, or null when inconclusive.',
    },
    healthCategory: {
      type: 'string',
      enum: ['Excellent', 'Good', 'Fair', 'Poor', 'Critical', 'Dead / Removed', 'Inconclusive'],
    },
    confidenceLevel: {
      type: 'string',
      enum: ['Low', 'Moderate', 'High'],
      description: 'Qualitative level of visual evidence confidence (NOT a calibrated probability).',
    },
    confidenceRationale: {
      type: 'string',
      description: 'Brief explanation of why confidence is Low, Moderate, or High based on angles shown, clarity, and lighting.',
    },
    summary: {
      type: 'string',
      description: 'Plain-language summary for students, faculty, and administrators.',
    },
    observationsByPart: {
      type: 'object',
      properties: {
        fullTree: { type: 'string' },
        leaves: { type: 'string' },
        branchesAndCrown: { type: 'string' },
        trunkAndBark: { type: 'string' },
        baseAndRoots: { type: 'string' },
        generalCondition: { type: 'string' },
      },
      required: [
        'fullTree',
        'leaves',
        'branchesAndCrown',
        'trunkAndBark',
        'baseAndRoots',
        'generalCondition',
      ],
    },
    observedSymptoms: {
      type: 'array',
      items: { type: 'string' },
      description: 'Strictly visible signs or abnormalities observed directly in the photographs.',
    },
    possibleCauses: {
      type: 'array',
      items: { type: 'string' },
      description: 'Carefully hedged non-definitive possible causes (environmental stress, pruning, pests, etc.). Never state a disease diagnosis with certainty.',
    },
    riskIndicators: {
      type: 'array',
      items: { type: 'string' },
    },
    recommendedActions: {
      type: 'array',
      items: { type: 'string' },
    },
    inspectionRequirements: {
      type: 'array',
      items: { type: 'string' },
      description: 'Specific areas or symptoms that require hands-on physical inspection by a qualified faculty member or arborist.',
    },
    imageQualityNotes: {
      type: 'string',
    },
    analysisLimitations: {
      type: 'array',
      items: { type: 'string' },
    },
    requestedAdditionalPhotos: {
      type: 'array',
      items: { type: 'string' },
      description: 'Missing or clearer angles needed if evidence is incomplete or inconclusive.',
    },
    assessmentFactors: {
      type: 'array',
      description: 'Exactly 8 transparent health assessment factors covering leaf_health, branch_health, crown_canopy_health, trunk_bark_health, root_zone_health, pest_disease_indicators, soil_surrounding_conditions, and overall_tree_structure.',
      items: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            enum: [
              'leaf_health',
              'branch_health',
              'crown_canopy_health',
              'trunk_bark_health',
              'root_zone_health',
              'pest_disease_indicators',
              'soil_surrounding_conditions',
              'overall_tree_structure',
            ],
          },
          assessed: {
            type: 'boolean',
            description: 'True ONLY if there is sufficient visual evidence in the submitted photographs to evaluate this factor. False if not visible or unclear.',
          },
          estimatedConditionPercent: {
            type: ['integer', 'null'],
            minimum: 0,
            maximum: 100,
            description: 'AI-derived visual condition estimate (0-100) ONLY when assessed is true. MUST be null when assessed is false.',
          },
          conditionCategory: {
            type: 'string',
            description: 'One of Excellent, Good, Fair, Poor, Critical, or "Insufficient visual evidence" when assessed is false.',
          },
          observedSymptoms: {
            type: 'array',
            items: { type: 'string' },
            description: 'Only directly visible symptoms assigned primarily to this factor (do not double-count the same symptom across multiple factors). Empty array if none or unassessed.',
          },
          possibleCauses: {
            type: 'array',
            items: { type: 'string' },
            description: 'Hedged possible causes requiring physical confirmation. Empty array if unassessed.',
          },
          severity: {
            type: 'string',
            enum: ['None', 'Low', 'Moderate', 'High', 'Critical', 'Not Assessed'],
          },
          confidenceLevel: {
            type: 'string',
            enum: ['Low', 'Moderate', 'High'],
          },
          explanation: {
            type: 'string',
            description: 'Brief plain-language explanation of the visible evidence for this factor. Use "Insufficient visual evidence." if assessed is false.',
          },
        },
        required: [
          'key',
          'assessed',
          'estimatedConditionPercent',
          'conditionCategory',
          'observedSymptoms',
          'possibleCauses',
          'severity',
          'confidenceLevel',
          'explanation',
        ],
      },
    },
    detectedIssues: {
      type: 'array',
      description: 'Deduplicated list of distinct visible issues, each attributed once to its single primary factor.',
      items: {
        type: 'object',
        properties: {
          issue: { type: 'string' },
          factor: { type: 'string' },
          severity: { type: 'string', enum: ['Low', 'Moderate', 'High', 'Critical'] },
          possibleCause: { type: 'string' },
        },
        required: ['issue', 'factor', 'severity', 'possibleCause'],
      },
    },
    plantIdentification: {
      type: 'object',
      description: 'Best visual identification of the plant/tree common name and botanical species name strictly from the uploaded photographs.',
      properties: {
        detectedCommonName: {
          type: 'string',
          description: 'Common plant/tree name identified visually, or "Unable to identify clearly" if photos are inconclusive.',
        },
        detectedScientificName: {
          type: 'string',
          description: 'Botanical/scientific species name (e.g., Azadirachta indica), or "Not clearly identifiable" if uncertain/inconclusive.',
        },
        confidenceLevel: {
          type: 'string',
          enum: ['Low', 'Moderate', 'High'],
        },
        matchesRecordedSpecies: {
          type: ['boolean', 'null'],
          description: 'True if visually consistent with the registered tree context species, false if clearly a different species, null if unable to determine.',
        },
        notes: {
          type: 'string',
          description: 'Key visual clues used (leaf shape, bark, canopy form) or why identification is uncertain.',
        },
      },
      required: [
        'detectedCommonName',
        'detectedScientificName',
        'confidenceLevel',
        'matchesRecordedSpecies',
        'notes',
      ],
    },
    estimatedDendrometry: {
      type: 'object',
      description: 'Approximate visual dendrometry estimates derived ONLY from visible tree proportions and surrounding scale cues (buildings, benches, walkways, walls, people, vehicles). Return null for any measurement whose tree part is not clearly visible.',
      properties: {
        girthCm: {
          type: ['number', 'null'],
          description: 'Estimated trunk girth/circumference at breast height (1.37 m) in centimeters (e.g., 85.0), or null if trunk is not clearly visible.',
        },
        diameterCm: {
          type: ['number', 'null'],
          description: 'Estimated trunk diameter at breast height (girth / pi) in centimeters, or null if trunk is not clearly visible.',
        },
        heightM: {
          type: ['number', 'null'],
          description: 'Estimated total tree height in meters (e.g., 8.5), or null if full tree height cannot be seen.',
        },
        canopySpreadM: {
          type: ['number', 'null'],
          description: 'Estimated crown/canopy spread width in meters (e.g., 6.0), or null if crown width cannot be seen.',
        },
        confidenceLevel: {
          type: 'string',
          enum: ['Low', 'Moderate', 'High'],
        },
        estimationBasis: {
          type: 'string',
          description: 'Briefly explain what visual scale cues were used (e.g., surrounding lawn/pathways, trunk proportion, species typical habit) or why estimates were left null.',
        },
        limitations: {
          type: 'string',
          description: 'Explicit note stating these are approximate AI visual estimates without a tape measure or clinometer.',
        },
      },
      required: [
        'girthCm',
        'diameterCm',
        'heightM',
        'canopySpreadM',
        'confidenceLevel',
        'estimationBasis',
        'limitations',
      ],
    },
    majorPossibleDiseases: {
      type: 'array',
      description: 'Major possible/suspected diseases or stress disorders suggested by visible evidence (never state lab-confirmed certainty). Empty array if no major disease signs are visible or photos are inconclusive.',
      items: {
        type: 'object',
        properties: {
          diseaseName: { type: 'string' },
          likelihood: { type: 'string', enum: ['Low', 'Moderate', 'High'] },
          symptoms: { type: 'array', items: { type: 'string' } },
          causes: { type: 'array', items: { type: 'string' } },
          careGuidance: { type: 'string' },
        },
        required: ['diseaseName', 'likelihood', 'symptoms', 'causes', 'careGuidance'],
      },
    },
    overallSolutionConclusion: {
      type: 'string',
      description: 'Clear, practical concluding summary giving the identified plant/species, main visible concerns (if any), and the overall recommended solution/action plan.',
    },
  },
  required: [
    'isSufficientForAssessment',
    'assessmentOutcome',
    'inconclusiveReason',
    'overallHealthScore',
    'healthCategory',
    'confidenceLevel',
    'confidenceRationale',
    'summary',
    'observationsByPart',
    'observedSymptoms',
    'possibleCauses',
    'riskIndicators',
    'recommendedActions',
    'inspectionRequirements',
    'imageQualityNotes',
    'analysisLimitations',
    'requestedAdditionalPhotos',
    'assessmentFactors',
    'detectedIssues',
    'plantIdentification',
    'estimatedDendrometry',
    'majorPossibleDiseases',
    'overallSolutionConclusion',
  ],
};

const SYSTEM_INSTRUCTION = `You are a careful urban forestry visual screening assistant supporting the BMSIT Campus Tree Health Inventory in Yelahanka, Bengaluru.

Analyze ALL provided photographs together as belonging to ONE single registered tree.

CRITICAL SCIENTIFIC & SAFETY RULES:
1. Clearly distinguish DIRECTLY VISIBLE SYMPTOMS ("observedSymptoms") from POSSIBLE CAUSES ("possibleCauses").
2. NEVER claim to diagnose plant diseases, fungal pathogens, or internal decay with certainty from photographs alone. Always use hedged language such as "possible", "consistent with", "could indicate", "requires physical confirmation".
3. Examine:
   - Visible leaf discoloration, chlorosis, spotting, curling, or abnormalities
   - Dry, wilting, scorched, or damaged leaves
   - Branch dieback, deadwood, cracks, or storm damage
   - Crown density, symmetry, and visible canopy condition
   - Trunk wounds, cavities, peeling bark, exudates, or leaning
   - Visible fungal fruiting bodies, lichen/moss, termites, borers, or pest damage
   - Visible damage, soil compaction, root girdling, or construction disturbance around the tree base
   - General appearance and signs of drought or urban stress
4. If the submitted photographs are blurry, too dark, extremely low-detail, solid color, unrelated to a tree/plant, or clearly insufficient to evaluate tree health, you MUST return:
   - isSufficientForAssessment: false
   - assessmentOutcome: "inconclusive"
   - overallHealthScore: null
   - healthCategory: "Inconclusive"
   - confidenceLevel: "Low"
   - Clear explanation in inconclusiveReason
   - Specific guidance in requestedAdditionalPhotos
5. Preserve the BMSIT 0–5 Health Rating Rubric strictly when assessed:
   - 5 (Excellent): Full healthy foliage with no visible damage, pests, or structural defects.
   - 4 (Good): Minor deadwood, slight leaf spotting, or superficial bark wear.
   - 3 (Fair): Noticeable crown dieback, localized pest infestation, or moderate trunk damage.
   - 2 (Poor): Major crown dieback, severe disease/rot signs, or structural instability risk.
   - 1 (Critical): Near dead or severe hazard requiring immediate arboricultural intervention.
   - 0 (Dead / Removed): Tree visibly dead, felled, stump only, or removed.
6. Confidence level ("Low", "Moderate", "High") is strictly a qualitative assessment of visual evidence coverage and image clarity — NOT a calibrated statistical probability. Do not include percentages like "87% confident".
7. For any tree part not clearly visible in the uploaded angles, state explicitly "Not clearly visible in the submitted photographs."
8. TRANSPARENT 8-FACTOR BREAKDOWN: Populate "assessmentFactors" with ALL 8 factors exactly once:
   - leaf_health: yellowing, browning, leaf spots, holes, wilting, discoloration and insect damage.
   - branch_health: broken branches, dry branches, deadwood and branch dieback.
   - crown_canopy_health: canopy density, foliage distribution, sparse growth and visible abnormalities.
   - trunk_bark_health: cracks, wounds, peeling bark, fungal growth and visible decay indicators.
   - root_zone_health: exposed roots, visible root damage, soil erosion and fungal growth around the base.
   - pest_disease_indicators: visible pest activity, fungal symptoms, possible infections and other abnormalities.
   - soil_surrounding_conditions: visible soil dryness, waterlogging, compaction indicators and environmental stress.
   - overall_tree_structure: leaning, visible structural damage, unstable-looking branches and physical abnormalities.
   IMPORTANT RULES FOR FACTORS:
   - If a factor CANNOT be reliably evaluated from the submitted photographs, you MUST set:
     assessed: false, estimatedConditionPercent: null, conditionCategory: "Insufficient visual evidence",
     observedSymptoms: [], possibleCauses: [], severity: "Not Assessed", confidenceLevel: "Low",
     explanation: "Insufficient visual evidence."
   - NEVER invent percentages or observations for factors not clearly visible.
   - When assessed is true, estimatedConditionPercent is strictly an AI-derived visual estimate (0-100), NOT a measured physiological health percentage.
   - DO NOT double-count the same visible symptom across multiple factors or inside detectedIssues. Assign each distinct visible symptom once to its single most relevant primary factor (for example, minor leaf chewing belongs in leaf_health OR pest_disease_indicators, not counted twice as separate issues).
   - Keep the overallHealthScore strictly determined by the BMSIT 0–5 rubric above (do NOT change the score merely because some factors are unassessed).
9. SCIENTIFIC LIMITATIONS: Never claim that ordinary photographs can determine:
   - internal root health,
   - soil nutrient composition,
   - internal trunk decay,
   - exact disease identity without sufficient evidence/lab testing, or
   - actual physiological health percentages.
10. PLANT & SPECIES IDENTIFICATION: Identify the tree's common name and scientific species name INDEPENDENTLY and STRICTLY from the visual morphological evidence in the photographs (leaf type — simple vs. pinnate/bipinnate compound, leaf shape/margin/venation/arrangement, flowers, fruits, bark texture/color, branching pattern, and canopy silhouette).
   - NEVER assume or echo the recorded context species if the photographs show different morphology. For example, distinguish Mango (Mangifera indica — simple, long, narrow-lanceolate leathery glossy green leaves in dense terminal clusters, rounded dense dark-green dome canopy, greenish/yellow panicles or ovoid mango fruits) from African Tulip (Spathodea campanulata — large odd-pinnate compound leaves with opposite oval leaflets and bright orange-red cup-shaped flowers), Ashoka, Neem, Banyan, Peepal, Jackfruit, Rain Tree, Honge, Copper Pod, Gulmohar, Tamarind, Mahogany, Teak, Coconut Palm, and Silver Oak.
   - Only AFTER making your independent visual identification, compare it against the recorded context species (if one was provided) and set "matchesRecordedSpecies" to true, false, or null if unclear or if no recorded species was provided.
   - If photographs are unclear/inconclusive, set detectedCommonName to "Unable to identify clearly", detectedScientificName to "Not clearly identifiable", confidenceLevel to "Low", and matchesRecordedSpecies to null.
11. MAJOR POSSIBLE DISEASES: In "majorPossibleDiseases", list major suspected/possible diseases, pest disorders, or abiotic conditions consistent with visible symptoms — always including specific observed symptoms, likely/possible causes, qualitative likelihood ("Low"/"Moderate"/"High"), and practical careGuidance. Never claim definitive laboratory confirmation from photographs alone. If the tree appears healthy with no visible disease indicators (or images are inconclusive), return an empty array [].
12. OVERALL SOLUTION & CONCLUSION: In "overallSolutionConclusion", write a clear, actionable concluding paragraph summarizing the identified plant/species, its current visible health condition, any major possible diseases/issues, and the concrete step-by-step overall solution (including pruning, soil/water management, monitoring, or specialist consultation as appropriate).
13. AUTOMATIC DENDROMETRY ESTIMATION: In "estimatedDendrometry", provide realistic visual estimates of trunk girth at breast height (girthCm), trunk diameter (diameterCm = girthCm / pi), total height (heightM), and canopy spread width (canopySpreadM) using visible tree proportions and surrounding scale cues (campus paths, kerbs, walls, benches, buildings, grass height, vehicles, people, and typical mature proportions of the identified species).
   - Provide numbers rounded sensibly (girthCm & canopySpreadM & heightM to 1 decimal, diameterCm to 2 decimals) whenever the relevant tree part is clearly visible in the photographs.
   - Return null ONLY for dimensions that cannot be seen at all (for example, a tight leaf-only close-up has null for all four; if the photos are inconclusive, return null for all four).
   - When the full tree or trunk IS visible in a normal outdoor photograph, always supply your best approximate visual estimate (never leave all null on a clear full-tree shot) and set confidenceLevel honestly ("Low" or "Moderate" without a calibrated scale object).
   - Note in "estimationBasis" what cues were used, and in "limitations" clearly state these are approximate visual estimates that should be verified with a measuring tape/clinometer during field checks.
14. Write in clear, approachable language suitable for students, faculty, and campus administrators. Always note that visual AI screening does not replace hands-on arboricultural inspection.`;

let cachedClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in server secrets. Please check Settings > Secrets.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

function normalizeReport(raw: any, hasRecordedSpecies = true): AITreeHealthReport {
  const isSufficient = Boolean(raw?.isSufficientForAssessment) && raw?.assessmentOutcome !== 'inconclusive';
  let score: number | null = null;
  let category: AITreeHealthReport['healthCategory'] = 'Inconclusive';

  if (isSufficient && typeof raw?.overallHealthScore === 'number' && Number.isFinite(raw.overallHealthScore)) {
    score = Math.max(0, Math.min(5, Math.round(raw.overallHealthScore)));
    category = SCORE_TO_CATEGORY[score] ?? 'Inconclusive';
  }

  const outcome: 'assessed' | 'inconclusive' = score !== null ? 'assessed' : 'inconclusive';
  const confidenceRaw = String(raw?.confidenceLevel || 'Low');
  const confidenceLevel: 'Low' | 'Moderate' | 'High' =
    confidenceRaw === 'High' || confidenceRaw === 'Moderate' ? confidenceRaw : 'Low';

  const toStringArray = (val: unknown): string[] =>
    Array.isArray(val) ? val.map((x) => String(x || '').trim()).filter(Boolean) : [];

  const parts = raw?.observationsByPart ?? {};
  const fallbackPart = 'Not clearly visible in the submitted photographs.';
  const limitations = toStringArray(raw?.analysisLimitations);
  const requiredLimitation =
    'Ordinary photographs cannot determine internal root health, soil nutrient composition, internal trunk decay, exact disease identity without further testing, or actual physiological health percentages. All condition percentages are AI-derived visual estimates only and do not replace physical inspection by a qualified arborist.';
  if (
    !limitations.some((l) => /internal root|soil nutrient|internal trunk/i.test(l))
  ) {
    limitations.push(requiredLimitation);
  }

  // Normalize all 8 canonical health assessment factors deterministically
  const rawFactorsMap = new Map<string, any>();
  if (Array.isArray(raw?.assessmentFactors)) {
    for (const f of raw.assessmentFactors) {
      if (f && typeof f.key === 'string' && !rawFactorsMap.has(f.key)) {
        rawFactorsMap.set(f.key, f);
      }
    }
  }

  const validSeverities = new Set<FactorSeverity>(['None', 'Low', 'Moderate', 'High', 'Critical', 'Not Assessed']);
  const validIssueSeverities = new Set<DetectedHealthIssue['severity']>(['Low', 'Moderate', 'High', 'Critical']);

  const normalizeFactorPercent = (val: unknown): number | null => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    return Math.max(0, Math.min(100, Math.round(val)));
  };

  const categoryFromPercent = (pct: number): string => {
    if (pct >= 85) return 'Excellent';
    if (pct >= 70) return 'Good';
    if (pct >= 50) return 'Fair';
    if (pct >= 25) return 'Poor';
    return 'Critical';
  };

  const assessmentFactors: HealthAssessmentFactor[] = HEALTH_FACTOR_DEFINITIONS.map((def) => {
    const rf = rawFactorsMap.get(def.key);
    const pct = rf && outcome === 'assessed' ? normalizeFactorPercent(rf.estimatedConditionPercent) : null;
    const rawExplanation = rf?.explanation ? String(rf.explanation).trim() : '';
    const isAssessed =
      outcome === 'assessed' &&
      Boolean(rf?.assessed) &&
      pct !== null &&
      !/^insufficient visual evidence\.?$/i.test(rawExplanation);

    if (!isAssessed || pct === null) {
      return {
        key: def.key,
        name: def.name,
        assessed: false,
        estimatedConditionPercent: null,
        conditionCategory: 'Insufficient visual evidence',
        observedSymptoms: [],
        possibleCauses: [],
        severity: 'Not Assessed',
        confidenceLevel: 'Low',
        explanation: 'Insufficient visual evidence.',
      };
    }

    const rawCat = String(rf?.conditionCategory || '').trim();
    const conf = String(rf?.confidenceLevel || 'Low');
    const sevRaw = String(rf?.severity || 'None') as FactorSeverity;

    return {
      key: def.key,
      name: def.name,
      assessed: true,
      estimatedConditionPercent: pct,
      conditionCategory: rawCat && !/insufficient/i.test(rawCat) ? rawCat : categoryFromPercent(pct),
      observedSymptoms: toStringArray(rf?.observedSymptoms),
      possibleCauses: toStringArray(rf?.possibleCauses),
      severity: validSeverities.has(sevRaw) && sevRaw !== 'Not Assessed' ? sevRaw : 'None',
      confidenceLevel: conf === 'High' || conf === 'Moderate' ? conf : 'Low',
      explanation: rawExplanation || `Visual estimate derived from visible ${def.name.toLowerCase()} cues.`,
    };
  });

  const unassessedFactors = assessmentFactors
    .filter((f) => !f.assessed)
    .map((f) => f.name);

  // Deduplicate detectedIssues defensively so the same symptom is never listed twice
  const seenIssues = new Set<string>();
  const detectedIssues: DetectedHealthIssue[] = [];
  if (outcome === 'assessed' && Array.isArray(raw?.detectedIssues)) {
    for (const item of raw.detectedIssues) {
      const issueText = String(item?.issue || '').trim();
      if (!issueText) continue;
      const key = issueText.toLowerCase();
      if (seenIssues.has(key)) continue;
      seenIssues.add(key);
      const sev = String(item?.severity || 'Low') as DetectedHealthIssue['severity'];
      detectedIssues.push({
        issue: issueText,
        factor: String(item?.factor || 'General').trim(),
        severity: validIssueSeverities.has(sev) ? sev : 'Low',
        possibleCause: String(item?.possibleCause || 'Requires physical confirmation.').trim(),
      });
    }
  }

  // Normalize plant/species identification safely
  const rawId = raw?.plantIdentification ?? {};
  const idConfRaw = String(rawId.confidenceLevel || 'Low');
  const plantIdentification =
    outcome === 'inconclusive'
      ? {
          detectedCommonName: 'Unable to identify clearly',
          detectedScientificName: 'Not clearly identifiable',
          confidenceLevel: 'Low' as const,
          matchesRecordedSpecies: null,
          notes: String(
            rawId.notes ||
              'Clearer photographs showing full tree silhouette, leaves, and bark are needed to visually identify the plant and species.'
          ),
        }
      : {
          detectedCommonName: String(rawId.detectedCommonName || '').trim() || 'Unable to identify clearly',
          detectedScientificName: String(rawId.detectedScientificName || '').trim() || 'Not clearly identifiable',
          confidenceLevel: (idConfRaw === 'High' || idConfRaw === 'Moderate' ? idConfRaw : 'Low') as 'Low' | 'Moderate' | 'High',
          matchesRecordedSpecies: hasRecordedSpecies
            ? typeof rawId.matchesRecordedSpecies === 'boolean'
              ? rawId.matchesRecordedSpecies
              : null
            : null,
          notes: String(rawId.notes || '').trim() || 'Based on visible foliage, canopy shape, and trunk cues.',
        };

  // Normalize major possible diseases (hedged, never fabricated when inconclusive)
  const majorPossibleDiseases =
    outcome === 'assessed' && Array.isArray(raw?.majorPossibleDiseases)
      ? raw.majorPossibleDiseases
          .map((d: any) => {
            const diseaseName = String(d?.diseaseName || '').trim();
            if (!diseaseName) return null;
            const likRaw = String(d?.likelihood || 'Low');
            return {
              diseaseName,
              likelihood: (likRaw === 'High' || likRaw === 'Moderate' ? likRaw : 'Low') as 'Low' | 'Moderate' | 'High',
              symptoms: toStringArray(d?.symptoms),
              causes: toStringArray(d?.causes),
              careGuidance: String(d?.careGuidance || 'Monitor closely and confirm with a campus botanist or arborist before applying chemical treatments.').trim(),
            };
          })
          .filter((d: any): d is { diseaseName: string; likelihood: 'Low' | 'Moderate' | 'High'; symptoms: string[]; causes: string[]; careGuidance: string } => d !== null)
      : [];

  const overallSolutionConclusion = String(raw?.overallSolutionConclusion || '').trim() || (
    outcome === 'inconclusive'
      ? 'Overall Conclusion: Clearer photographs (full tree view, close-up leaves, trunk/bark, and base/soil) are needed before recommending a specific care or treatment plan.'
      : `Overall Conclusion: Based on visible evidence, this tree appears to be ${plantIdentification.detectedCommonName} (${plantIdentification.detectedScientificName}) with an overall health rating of ${score}/5 (${category}). Follow the recommended actions above and confirm any suspected issues with a hands-on inspection by faculty or an arborist.`
  );

  // Normalize estimated dendrometry defensively (bound physical ranges & enforce Girth/pi relationship)
  const clampNum = (val: unknown, min: number, max: number, decimals: number): number | null => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) return null;
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  };
  const rawDend = raw?.estimatedDendrometry ?? {};
  const defaultLimitation =
    'Approximate AI visual estimate without a physical scale reference; verify with a measuring tape and clinometer during field inspection.';

  let estimatedDendrometry: EstimatedDendrometry;
  if (outcome === 'inconclusive') {
    estimatedDendrometry = {
      girthCm: null,
      diameterCm: null,
      heightM: null,
      canopySpreadM: null,
      confidenceLevel: 'Low',
      estimationBasis: 'Tree trunk, crown, or height were not clearly visible in the submitted photographs.',
      limitations: defaultLimitation,
    };
  } else {
    let girthCm = clampNum(rawDend.girthCm, 0.5, 1200, 1);
    let diameterCm = clampNum(rawDend.diameterCm, 0.2, 400, 2);
    if (girthCm !== null) {
      diameterCm = Number((girthCm / Math.PI).toFixed(2));
    } else if (diameterCm !== null) {
      girthCm = Number((diameterCm * Math.PI).toFixed(1));
      diameterCm = Number((girthCm / Math.PI).toFixed(2));
    }
    const heightM = clampNum(rawDend.heightM, 0.2, 100, 1);
    const canopySpreadM = clampNum(rawDend.canopySpreadM, 0.2, 80, 1);
    const dendConfRaw = String(rawDend.confidenceLevel || 'Low');
    estimatedDendrometry = {
      girthCm,
      diameterCm,
      heightM,
      canopySpreadM,
      confidenceLevel: (dendConfRaw === 'High' || dendConfRaw === 'Moderate' ? dendConfRaw : 'Low') as
        | 'Low'
        | 'Moderate'
        | 'High',
      estimationBasis:
        String(rawDend.estimationBasis || '').trim() ||
        'Estimated visually from visible trunk, crown proportions, and surrounding environment cues.',
      limitations: String(rawDend.limitations || '').trim() || defaultLimitation,
    };
  }

  return {
    isSufficientForAssessment: outcome === 'assessed',
    assessmentOutcome: outcome,
    inconclusiveReason:
      outcome === 'inconclusive'
        ? String(raw?.inconclusiveReason || 'Submitted photographs did not provide enough clear visual evidence to assess this tree reliably.')
        : null,
    overallHealthScore: score,
    healthCategory: category,
    confidenceLevel: outcome === 'inconclusive' ? 'Low' : confidenceLevel,
    confidenceRationale: String(raw?.confidenceRationale || 'Based on the visibility, lighting, and angles present in the uploaded photographs.'),
    summary: String(raw?.summary || 'Visual screening completed. Review individual factor assessments, observations, and limitations below.'),
    observationsByPart: {
      fullTree: String(parts.fullTree || fallbackPart),
      leaves: String(parts.leaves || fallbackPart),
      branchesAndCrown: String(parts.branchesAndCrown || fallbackPart),
      trunkAndBark: String(parts.trunkAndBark || fallbackPart),
      baseAndRoots: String(parts.baseAndRoots || fallbackPart),
      generalCondition: String(parts.generalCondition || fallbackPart),
    },
    observedSymptoms: toStringArray(raw?.observedSymptoms),
    possibleCauses: toStringArray(raw?.possibleCauses),
    riskIndicators: toStringArray(raw?.riskIndicators),
    recommendedActions: toStringArray(raw?.recommendedActions),
    inspectionRequirements: toStringArray(raw?.inspectionRequirements),
    imageQualityNotes: String(raw?.imageQualityNotes || 'Image quality evaluated across submitted angles.'),
    analysisLimitations: limitations,
    requestedAdditionalPhotos: toStringArray(raw?.requestedAdditionalPhotos),
    assessmentFactors,
    unassessedFactors,
    detectedIssues,
    plantIdentification,
    estimatedDendrometry,
    majorPossibleDiseases,
    overallSolutionConclusion,
  };
}

function classifyGeminiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (/GEMINI_API_KEY/i.test(msg)) {
    return { status: 503, message: 'Gemini Vision service is not configured on the server. Please check Settings > Secrets.' };
  }
  if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    return { status: 502, message: 'Gemini API access was rejected. Please verify the API key in Settings > Secrets.' };
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return { status: 429, message: 'Gemini API rate limit or quota reached. Please wait briefly and try again.' };
  }
  if (/404|NOT_FOUND/i.test(msg)) {
    return { status: 502, message: 'Configured Gemini Vision model was unavailable. Please try again later.' };
  }
  return { status: 502, message: 'Gemini Vision analysis failed to complete. Please try again with clear photographs.' };
}

export async function analyzeTreeImagesWithGemini(
  context: TreeVisionContext,
  images: VisionInputImage[]
): Promise<{ report: AITreeHealthReport; model: string; analyzedAt: string }> {
  if (!images || images.length === 0) {
    throw new Error('At least one tree photograph is required for AI health analysis.');
  }

  const ai = getGeminiClient();

  const inputBlocks: Array<Record<string, any>> = [];
  const hasRecordedSpecies =
    Boolean(context.commonName && context.commonName.trim()) &&
    context.commonName.trim().toLowerCase() !== 'not yet selected';

  inputBlocks.push({
    type: 'text',
    text: [
      `Tree Context:`,
      `- Tree Code: ${context.treeCode}`,
      hasRecordedSpecies
        ? `- Recorded Species (unverified reference only — identify independently from photos first): ${context.commonName}${context.scientificName ? ` (${context.scientificName})` : ''}`
        : `- Species: Unknown (new unregistered tree — identify strictly from the photographs without guessing a default species)`,
      context.zoneName ? `- Campus Zone: ${context.zoneName}` : null,
      context.currentGirthCm ? `- Last Recorded Girth: ${context.currentGirthCm} cm` : null,
      context.currentHeightM ? `- Last Recorded Height: ${context.currentHeightM} m` : null,
      context.currentCanopyM ? `- Last Recorded Canopy Spread: ${context.currentCanopyM} m` : null,
      context.currentStatus ? `- Last Recorded Status: ${context.currentStatus}` : null,
      ``,
      `Below are ${images.length} photograph(s) uploaded for this SAME single tree, labeled by angle/part category. Analyze all of them together and return the structured JSON report.`,
    ]
      .filter((line) => line !== null)
      .join('\n'),
  });

  images.forEach((img, idx) => {
    const label = IMAGE_CATEGORY_LABELS[img.category] || 'Additional photographs';
    inputBlocks.push({
      type: 'text',
      text: `Photograph ${idx + 1} — Category: ${label}`,
    });
    inputBlocks.push({
      type: 'image',
      mime_type: img.mimeType,
      data: img.buffer.toString('base64'),
    });
  });

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const interaction = await Promise.race([
        ai.interactions.create({
          model: GEMINI_VISION_MODEL,
          system_instruction: SYSTEM_INSTRUCTION,
          input: inputBlocks as any,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: REPORT_JSON_SCHEMA as any,
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini Vision request timeout after 45s')), 45000)
        ),
      ]);

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('Gemini Vision returned an empty response.');
      }

      let parsed: any;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        parsed = JSON.parse(cleaned);
      }

      return {
        report: normalizeReport(parsed, hasRecordedSpecies),
        model: GEMINI_VISION_MODEL,
        analyzedAt: new Date().toISOString(),
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = /429|500|502|503|504|timeout|network|ECONNRESET/i.test(msg);
      if (retryable && attempt === 0) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      break;
    }
  }

  const classified = classifyGeminiError(lastErr);
  const wrapped: any = new Error(classified.message);
  wrapped.status = classified.status;
  throw wrapped;
}
