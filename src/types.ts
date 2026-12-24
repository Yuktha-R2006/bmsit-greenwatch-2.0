export type UserRole = 'admin' | 'faculty' | 'student' | 'public';

export interface User {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  department: string | null;
  usn_or_id: string | null;
  is_active?: number;
  created_at?: string;
}

export interface Species {
  id: number;
  common_name: string;
  scientific_name: string;
  family: string | null;
  native_status: string;
  avg_canopy_m: number | null;
  description: string | null;
  approved_tree_count?: number;
}

export interface Zone {
  id: number;
  code: string;
  name: string;
  description: string | null;
  color: string;
  boundary_geojson: string | null;
  assigned_surveyor_id: number | null;
  assigned_surveyor_name?: string | null;
  total_trees?: number;
  approved_trees?: number;
  pending_trees?: number;
  healthy_trees?: number;
}

export interface TreeRecord {
  id: number;
  tree_code: string;
  physical_tag_no?: string | null;
  species_id: number;
  zone_id: number | null;
  latitude: number;
  longitude: number;
  gps_accuracy_m: number | null;
  location_address?: string | null;
  planted_date: string | null;
  is_newly_planted: number;
  current_girth_cm: number;
  current_diameter_cm: number;
  current_height_m: number;
  current_canopy_m: number;
  current_health_score: number;
  status: 'Alive' | 'Dead' | 'Felled' | 'Missing' | 'Newly Planted';
  verification_status: 'Pending' | 'Approved' | 'Rejected';
  verified_by: number | null;
  verified_at: string | null;
  review_comment: string | null;
  created_by: number | null;
  last_survey_date: string;
  created_at: string;
  updated_at: string;
  common_name: string;
  scientific_name: string;
  family?: string | null;
  native_status?: string;
  species_description?: string | null;
  zone_name: string | null;
  zone_code: string | null;
  zone_color?: string | null;
  creator_name?: string | null;
  verifier_name?: string | null;
  primary_photo?: string | null;
  survey_count?: number;
}

export interface SurveyRecord {
  id: number;
  tree_id: number;
  surveyor_id: number | null;
  surveyor_name: string;
  survey_date: string;
  previous_girth_cm: number | null;
  girth_cm: number;
  diameter_cm: number;
  height_m: number;
  canopy_spread_m: number;
  previous_health_score: number | null;
  health_score: number;
  status: string;
  condition_notes: string | null;
  gps_accuracy_m: number | null;
  location_address?: string | null;
  latitude: number;
  longitude: number;
  verification_status: 'Pending' | 'Approved' | 'Rejected';
  reviewed_by: number | null;
  reviewer_name?: string | null;
  review_comment: string | null;
  created_at: string;
}

export interface PhotoRecord {
  id: number;
  tree_id: number;
  survey_id: number | null;
  file_path: string;
  original_name: string | null;
  mime_type: string | null;
  file_size: number | null;
  category?: string | null;
  assessment_key?: string | null;
  storage_type?: 'gridfs' | 'local';
  created_at: string;
}

export type TreeImageCategory =
  | 'full_tree'
  | 'leaves'
  | 'branches_crown'
  | 'trunk_bark'
  | 'base_roots'
  | 'additional';

export const TREE_IMAGE_CATEGORIES: {
  id: TreeImageCategory;
  label: string;
  hint: string;
}[] = [
  { id: 'full_tree', label: 'Full tree view', hint: 'Entire tree silhouette & surroundings' },
  { id: 'leaves', label: 'Leaves', hint: 'Close-up of foliage, color & spots' },
  { id: 'branches_crown', label: 'Branches and crown', hint: 'Upper canopy, density & deadwood' },
  { id: 'trunk_bark', label: 'Trunk and bark', hint: 'Surface wounds, pests or fungal growth' },
  { id: 'base_roots', label: 'Base and roots', hint: 'Root flare, soil & base damage' },
  { id: 'additional', label: 'Additional photographs', hint: 'Extra angles or close-ups of concern' },
];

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

export interface PlantIdentification {
  detectedCommonName: string;
  detectedScientificName: string;
  confidenceLevel: 'Low' | 'Moderate' | 'High';
  matchesRecordedSpecies: boolean | null;
  notes: string;
}

export interface PossibleDisease {
  diseaseName: string;
  likelihood: 'Low' | 'Moderate' | 'High';
  symptoms: string[];
  causes: string[];
  careGuidance: string;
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

export interface AIHealthReport {
  isSufficientForAssessment: boolean;
  assessmentOutcome: 'assessed' | 'inconclusive';
  inconclusiveReason: string | null;
  overallHealthScore: number | null;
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
  // Optional backward-compatible transparency breakdown (older stored assessments omit these)
  assessmentFactors?: HealthAssessmentFactor[];
  unassessedFactors?: string[];
  detectedIssues?: DetectedHealthIssue[];
  // Optional backward-compatible plant ID, dendrometry estimates, possible diseases, and overall conclusion
  plantIdentification?: PlantIdentification;
  estimatedDendrometry?: EstimatedDendrometry;
  majorPossibleDiseases?: PossibleDisease[];
  overallSolutionConclusion?: string;
}

export interface AIHealthAssessment {
  id: string;
  assessment_key: string;
  tree_id: number;
  tree_code: string;
  species_common_name: string;
  species_scientific_name: string;
  assessed_by_id: number | null;
  assessed_by_name: string;
  assessed_at: string;
  saved: boolean;
  saved_at: string | null;
  notes: string | null;
  model: string;
  image_count: number;
  previous_health_score: number | null;
  health_score: number | null;
  health_category: string;
  health_delta: number | null;
  assessment_outcome: 'assessed' | 'inconclusive';
  confidence_level: 'Low' | 'Moderate' | 'High';
  report: AIHealthReport;
  linked_survey_id: number | null;
  verification_status: string;
  images: PhotoRecord[];
  created_at: string;
}

export interface DashboardStats {
  summary: {
    total_trees: number;
    healthy_trees: number;
    attention_trees: number;
    lost_trees: number;
    newly_planted_trees: number;
    total_canopy_area_m2: number;
    pending_verification: number;
    active_species_count: number;
    catalog_species_count: number;
    zones_count: number;
  };
  healthDistribution: { score: number; count: number }[];
  speciesDistribution: { id: number; common_name: string; scientific_name: string; native_status: string; count: number }[];
  zoneDistribution: { id: number; code: string; name: string; color: string; approved_count: number; pending_count: number; healthy_count: number }[];
  recentRegistrations: any[];
  surveyTimeline: { date: string; survey_count: number; lost_count: number; planted_count: number }[];
}

export interface LossStats {
  dates: string[];
  fromDate: string | null;
  toDate: string | null;
  metrics: {
    totalLost: number;
    newlyPlanted: number;
    netChange: number;
    canopyAreaChangeM2: number;
    healthImprovements: number;
    healthDeclines: number;
    fromCount: number;
    toCount: number;
  };
  zoneBreakdown?: {
    zone_name: string;
    baseline_count: number;
    lost_count: number;
    newly_planted: number;
    loss_pct: number;
  }[];
  changes: {
    id: number;
    tree_code: string;
    latitude: number;
    longitude: number;
    common_name: string;
    scientific_name: string;
    zone_name: string | null;
    changeType: 'newly_planted' | 'lost' | 'improved' | 'declined';
    fromSurvey: SurveyRecord | null;
    toSurvey: SurveyRecord | null;
  }[];
}

// Chave et al. pantropical allometric biomass estimate -> CO2e (kg)
export function estimateCarbonStorageKg(diameterCm: number, heightM: number): number {
  if (!Number.isFinite(diameterCm) || !Number.isFinite(heightM) || diameterCm <= 0 || heightM <= 0) {
    return 0;
  }
  const woodDensity = 0.6;
  const agbKg = 0.0673 * Math.pow(woodDensity * diameterCm * diameterCm * heightM, 0.976);
  const totalBiomassKg = agbKg * 1.24; // include root-to-shoot ratio ~0.24
  const carbonKg = totalBiomassKg * 0.47;
  return Number((carbonKg * 3.67).toFixed(1));
}

export interface OfflineDraft {
  id: string;
  kind: 'new_tree' | 'repeat_survey';
  treeId?: number;
  treeCode?: string;
  payload: Record<string, any>;
  photos: File[];
  createdAt: string;
  lastError?: string;
}

export const HEALTH_RUBRIC = [
  {
    score: 5,
    label: 'Excellent',
    color: '#16A34A',
    bg: '#DCFCE7',
    text: '#14532D',
    description: 'Full healthy foliage with no visible damage, pests, or structural defects.',
  },
  {
    score: 4,
    label: 'Good',
    color: '#22C55E',
    bg: '#ECFDF5',
    text: '#166534',
    description: 'Minor deadwood, slight leaf spotting, or superficial bark wear.',
  },
  {
    score: 3,
    label: 'Fair',
    color: '#EAB308',
    bg: '#FEF9C3',
    text: '#854D0E',
    description: 'Noticeable crown dieback, localized pest infestation, or moderate trunk damage.',
  },
  {
    score: 2,
    label: 'Poor',
    color: '#EA580C',
    bg: '#FFEDD5',
    text: '#9A3412',
    description: 'Major crown dieback, severe disease/rot, or structural instability risk.',
  },
  {
    score: 1,
    label: 'Critical',
    color: '#DC2626',
    bg: '#FEE2E2',
    text: '#991B1B',
    description: 'Near dead or severe hazard requiring immediate arboricultural intervention.',
  },
  {
    score: 0,
    label: 'Dead / Removed',
    color: '#64748B',
    bg: '#F1F5F9',
    text: '#334155',
    description: 'Tree recorded as Dead, Felled, or Missing from the site.',
  },
] as const;

export function getHealthMeta(score: number) {
  return HEALTH_RUBRIC.find((r) => r.score === score) ?? HEALTH_RUBRIC[5];
}
