import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Eye,
  HelpCircle,
  Info,
  Leaf,
  Loader2,
  QrCode,
  RefreshCw,
  Ruler,
  Save,
  ScanSearch,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, getAuthToken, resolveApiUrl } from '../lib/api';
import { optimizeTreeImageForUpload } from '../lib/imageResize';
import { AuthenticatedImage } from './AuthenticatedImage';
import { CameraCaptureModal } from './CameraCaptureModal';
import { MobileQRModal } from './MobileQRModal';
import {
  getHealthMeta,
  TREE_IMAGE_CATEGORIES,
  type AIHealthAssessment,
  type FactorSeverity,
  type TreeImageCategory,
  type TreeRecord,
  type User,
} from '../types';

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 8;

interface SelectedPhoto {
  id: string;
  file: File;
  previewUrl: string;
  category: TreeImageCategory;
}

interface AIHealthAnalysisPanelProps {
  tree: TreeRecord;
  user: User | null;
  onDataChanged: () => void;
}

function getCategoryLabel(id: string | null | undefined): string {
  return TREE_IMAGE_CATEGORIES.find((c) => c.id === id)?.label ?? 'Additional photographs';
}

function getConfidenceStyle(level: 'Low' | 'Moderate' | 'High') {
  if (level === 'High') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (level === 'Moderate') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-slate-300 bg-slate-100 text-slate-700';
}

function getConditionBarColor(pct: number): string {
  if (pct >= 85) return '#16A34A';
  if (pct >= 70) return '#22C55E';
  if (pct >= 50) return '#EAB308';
  if (pct >= 25) return '#EA580C';
  return '#DC2626';
}

function getSeverityStyle(severity: FactorSeverity): string {
  switch (severity) {
    case 'Critical':
      return 'border-red-300 bg-red-50 text-red-900';
    case 'High':
      return 'border-orange-300 bg-orange-50 text-orange-900';
    case 'Moderate':
      return 'border-amber-300 bg-amber-50 text-amber-900';
    case 'Low':
      return 'border-sky-200 bg-sky-50 text-sky-900';
    case 'None':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    default:
      return 'border-slate-200 bg-slate-100 text-slate-600';
  }
}

interface ReportCardProps {
  assessment: AIHealthAssessment;
  showSaveControls?: boolean;
  saving?: boolean;
  deleting?: boolean;
  onSave?: (notes: string, createSurvey: boolean) => void;
  onDiscard?: () => void;
  onDelete?: () => void;
  canDelete?: boolean;
  authKey?: string | number | null;
}

const AIReportCard: React.FC<ReportCardProps> = ({
  assessment,
  showSaveControls = false,
  saving = false,
  deleting = false,
  onSave,
  onDiscard,
  onDelete,
  canDelete = false,
  authKey = null,
}) => {
  const [notes, setNotes] = useState(assessment.notes || '');
  const [createSurvey, setCreateSurvey] = useState(false);

  const report = assessment.report;
  const isInconclusive = assessment.assessment_outcome === 'inconclusive' || assessment.health_score === null;
  const hm = !isInconclusive && assessment.health_score !== null ? getHealthMeta(assessment.health_score) : null;

  const partEntries = [
    { label: 'Full tree view', text: report.observationsByPart.fullTree },
    { label: 'Leaves', text: report.observationsByPart.leaves },
    { label: 'Branches and crown', text: report.observationsByPart.branchesAndCrown },
    { label: 'Trunk and bark', text: report.observationsByPart.trunkAndBark },
    { label: 'Base and roots', text: report.observationsByPart.baseAndRoots },
    { label: 'General condition', text: report.observationsByPart.generalCondition },
  ];

  return (
    <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5">
      {/* Header metadata */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono font-semibold text-[#14532D]">{assessment.tree_code}</span>
            <span aria-hidden="true">·</span>
            <span>
              {assessment.species_common_name}
              {assessment.species_scientific_name ? (
                <span className="italic text-slate-400"> ({assessment.species_scientific_name})</span>
              ) : null}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{(assessment.assessed_at || '').slice(0, 10)}</span>
            <span aria-hidden="true">·</span>
            <span>{assessment.image_count} photo(s) analyzed</span>
          </div>
          <h4 className="mt-1 text-base font-semibold text-slate-900">
            AI Visual Health Assessment Report
          </h4>
          <p className="mt-0.5 text-xs text-slate-500">
            Assessed by {assessment.assessed_by_name}
            {assessment.saved ? ' · Saved to MongoDB Atlas' : ' · Draft preview (not saved to history yet)'}
          </p>
        </div>

        {/* Score and Confidence kept clearly separate */}
        <div className="flex flex-wrap items-stretch gap-3">
          <div
            className="min-w-[138px] rounded-lg border px-3.5 py-2 text-right"
            style={
              isInconclusive
                ? { borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' }
                : { borderColor: hm?.color || '#14532D', backgroundColor: hm?.bg || '#F0FDF4' }
            }
          >
            <div className="text-[10px] font-medium uppercase tracking-wide text-slate-600">
              Overall Health Score
            </div>
            {isInconclusive ? (
              <div className="mt-0.5 text-sm font-semibold text-slate-700">Inconclusive</div>
            ) : (
              <div className="mt-0.5 font-mono text-base font-bold" style={{ color: hm?.text || '#14532D' }}>
                {assessment.health_score}/5 · {assessment.health_category}
              </div>
            )}
          </div>

          <div className={`min-w-[138px] rounded-lg border px-3.5 py-2 text-right ${getConfidenceStyle(assessment.confidence_level)}`}>
            <div className="text-[10px] font-medium uppercase tracking-wide opacity-80">
              Evidence Confidence
            </div>
            <div className="mt-0.5 text-sm font-semibold">{assessment.confidence_level}</div>
            <div className="text-[10px] opacity-75">Qualitative rating only</div>
          </div>
        </div>
      </div>

      {/* Inconclusive alert */}
      {isInconclusive && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <div className="flex items-start gap-2">
            <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div className="space-y-1.5">
              <div className="font-semibold">Photographs were insufficient for a reliable health score</div>
              <p>{report.inconclusiveReason || 'Please upload clearer, well-lit photographs showing multiple angles of this tree.'}</p>
              {report.requestedAdditionalPhotos.length > 0 && (
                <ul className="list-disc pl-4 pt-1 space-y-0.5">
                  {report.requestedAdditionalPhotos.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Summary & Confidence Rationale */}
      <div className="space-y-2 rounded-lg border border-slate-100 bg-slate-50/70 p-4">
        <p className="text-sm leading-relaxed text-slate-800">{report.summary}</p>
        <p className="text-xs text-slate-600">
          <span className="font-semibold text-slate-700">Why confidence is {assessment.confidence_level}:</span>{' '}
          {report.confidenceRationale} <span className="italic text-slate-500">(Not a scientifically calibrated probability.)</span>
        </p>
      </div>

      {/* AI Plant & Species Identification */}
      {report.plantIdentification && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/35 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#14532D]">
                <Leaf className="h-3.5 w-3.5" />
                AI-Detected Plant &amp; Species Identification
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {report.plantIdentification.detectedCommonName}
                <span className="ml-2 text-xs font-normal italic text-slate-600">
                  ({report.plantIdentification.detectedScientificName})
                </span>
              </div>
              <p className="text-xs text-slate-600">{report.plantIdentification.notes}</p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
              <span className={`rounded border px-2 py-0.5 ${getConfidenceStyle(report.plantIdentification.confidenceLevel)}`}>
                ID Confidence: {report.plantIdentification.confidenceLevel}
              </span>
              {report.plantIdentification.matchesRecordedSpecies === true && (
                <span className="rounded border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-emerald-900">
                  Matches Recorded Species
                </span>
              )}
              {report.plantIdentification.matchesRecordedSpecies === false && (
                <span className="rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-amber-900">
                  Differs from Recorded Species
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AI-Estimated Dendrometry Measurements */}
      {report.estimatedDendrometry && (
        <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-800">
              <Ruler className="h-3.5 w-3.5 text-[#14532D]" />
              AI-Estimated Dendrometry Measurements
            </div>
            <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${getConfidenceStyle(report.estimatedDendrometry.confidenceLevel)}`}>
              Estimate Confidence: {report.estimatedDendrometry.confidenceLevel}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Est. Girth (1.37 m)</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {report.estimatedDendrometry.girthCm !== null
                  ? `${report.estimatedDendrometry.girthCm} cm`
                  : 'Not visible'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Est. Diameter (G/π)</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {report.estimatedDendrometry.diameterCm !== null
                  ? `${report.estimatedDendrometry.diameterCm} cm`
                  : 'Not visible'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Est. Height</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {report.estimatedDendrometry.heightM !== null
                  ? `${report.estimatedDendrometry.heightM} m`
                  : 'Not visible'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Est. Canopy Spread</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {report.estimatedDendrometry.canopySpreadM !== null
                  ? `${report.estimatedDendrometry.canopySpreadM} m`
                  : 'Not visible'}
              </div>
            </div>
          </div>
          <p className="text-xs text-slate-600">
            {report.estimatedDendrometry.estimationBasis}{' '}
            <span className="italic text-slate-500">{report.estimatedDendrometry.limitations}</span>
          </p>
        </div>
      )}

      {/* Analyzed Photographs Strip */}
      {assessment.images.length > 0 && (
        <div>
          <h5 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Photographs Analyzed ({assessment.images.length})
          </h5>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
            {assessment.images.map((img) => (
              <div key={img.id} className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                <AuthenticatedImage
                  src={img.file_path}
                  alt={getCategoryLabel(img.category)}
                  authKey={authKey}
                  className="h-28 w-full object-cover"
                />
                <div className="truncate px-2 py-1 text-[11px] font-medium text-slate-700">
                  {getCategoryLabel(img.category)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Eight Transparent Health Assessment Factors (when available) */}
      {Array.isArray(report.assessmentFactors) && report.assessmentFactors.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h5 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-700">
                <Eye className="h-3.5 w-3.5 text-[#14532D]" />
                Health Assessment Factors ({report.assessmentFactors.length})
              </h5>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Condition percentages are <strong>AI-derived visual estimates</strong> from visible cues only — not scientifically measured physiological health percentages.
              </p>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              {report.assessmentFactors.filter((f) => f.assessed).length}/8 visually assessed
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {report.assessmentFactors.map((factor) => {
              const hasPct = factor.assessed && factor.estimatedConditionPercent !== null;
              const barColor = hasPct ? getConditionBarColor(factor.estimatedConditionPercent!) : '#CBD5E1';

              return (
                <div
                  key={factor.key}
                  className={`flex flex-col gap-2 rounded-lg border p-3.5 ${
                    hasPct ? 'border-slate-200 bg-white' : 'border-dashed border-slate-300 bg-slate-50/70'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-900">{factor.name}</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
                      <span className={`rounded border px-1.5 py-0.5 ${getSeverityStyle(factor.severity)}`}>
                        Severity: {factor.severity}
                      </span>
                      <span className={`rounded border px-1.5 py-0.5 ${getConfidenceStyle(factor.confidenceLevel)}`}>
                        Conf: {factor.confidenceLevel}
                      </span>
                    </div>
                  </div>

                  {/* Condition percentage progress bar OR explicit insufficient evidence notice */}
                  {hasPct ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-slate-700">
                          {factor.conditionCategory} <span className="text-slate-400 font-normal">(visual estimate)</span>
                        </span>
                        <span className="font-mono font-semibold tabular-nums text-slate-900">
                          {factor.estimatedConditionPercent}%
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${factor.estimatedConditionPercent}%`, backgroundColor: barColor }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="rounded border border-slate-200 bg-slate-100/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-600">
                      Insufficient visual evidence.
                    </div>
                  )}

                  <p className="text-[11px] leading-relaxed text-slate-600">{factor.explanation}</p>

                  {hasPct && factor.observedSymptoms.length > 0 && (
                    <div className="space-y-0.5 border-t border-slate-100 pt-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Observed Symptoms
                      </div>
                      <ul className="list-disc pl-4 text-[11px] text-slate-700">
                        {factor.observedSymptoms.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {hasPct && factor.possibleCauses.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                        Possible Causes (Unconfirmed)
                      </div>
                      <ul className="list-disc pl-4 text-[11px] text-amber-950/90">
                        {factor.possibleCauses.map((c, idx) => (
                          <li key={idx}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Detected Issues & Severity (deduplicated across factors) */}
      {Array.isArray(report.detectedIssues) && report.detectedIssues.length > 0 && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
          <h5 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Detected Issues &amp; Severity ({report.detectedIssues.length})
          </h5>
          <div className="divide-y divide-slate-100 text-xs">
            {report.detectedIssues.map((issueItem, idx) => (
              <div key={idx} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-900">{issueItem.issue}</div>
                  <div className="text-[11px] text-slate-500">
                    Primary factor: <span className="font-medium text-slate-700">{issueItem.factor}</span>
                    {' · '}Possible cause: <span className="text-amber-900">{issueItem.possibleCause}</span>
                  </div>
                </div>
                <span className={`shrink-0 self-start rounded border px-2 py-0.5 text-[10px] font-semibold ${getSeverityStyle(issueItem.severity)}`}>
                  {issueItem.severity}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Unassessed Factors Callout */}
      {Array.isArray(report.unassessedFactors) && report.unassessedFactors.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
          <span className="font-semibold text-slate-800">Unassessed Factors (Insufficient visual evidence):</span>{' '}
          {report.unassessedFactors.join(', ')}
        </div>
      )}

      {/* Observations by tree part (preserved for older assessments & angle summary) */}
      <div>
        <h5 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
          <Eye className="h-3.5 w-3.5 text-[#14532D]" /> Observations by Tree Part
        </h5>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {partEntries.map((part) => (
            <div key={part.label} className="rounded-lg border border-slate-200 bg-slate-50/40 p-3">
              <div className="text-xs font-semibold text-slate-800">{part.label}</div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">{part.text}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Visible Symptoms vs Possible Causes (strictly separated) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 p-4">
          <h5 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-700">
            Directly Observed Symptoms
          </h5>
          {report.observedSymptoms.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700">
              {report.observedSymptoms.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">No prominent visual abnormalities observed in the provided angles.</p>
          )}
        </div>

        <div className="rounded-lg border border-amber-200/80 bg-amber-50/30 p-4">
          <h5 className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-900">
            Possible Causes (Requires Confirmation)
          </h5>
          {report.possibleCauses.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs text-amber-950/90">
              {report.possibleCauses.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">No specific stress or damage causes suggested from visible evidence.</p>
          )}
        </div>
      </div>

      {/* Risks, Recommendations, Physical Inspection */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-lg border border-red-200/70 bg-red-50/25 p-3.5">
          <h5 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-red-900">
            <ShieldAlert className="h-3.5 w-3.5" /> Risk Indicators
          </h5>
          {report.riskIndicators.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs text-red-950/90">
              {report.riskIndicators.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">No immediate visual hazard indicators noted.</p>
          )}
        </div>

        <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/30 p-3.5">
          <h5 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#14532D]">
            <ClipboardCheck className="h-3.5 w-3.5" /> Recommended Actions
          </h5>
          {report.recommendedActions.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs text-emerald-950">
              {report.recommendedActions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">Continue routine periodic monitoring.</p>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3.5">
          <h5 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> Physical Inspection Needed
          </h5>
          {report.inspectionRequirements.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700">
              {report.inspectionRequirements.map((reqItem, i) => (
                <li key={i}>{reqItem}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">Confirm condition during the next scheduled campus survey.</p>
          )}
        </div>
      </div>

      {/* Major Possible Diseases & Conditions */}
      {Array.isArray(report.majorPossibleDiseases) && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-800">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-700" />
              Major Possible Diseases &amp; Conditions ({report.majorPossibleDiseases.length})
            </h5>
            <span className="text-[10px] text-slate-500">
              Visual screening only — requires physical/lab confirmation
            </span>
          </div>

          {report.majorPossibleDiseases.length === 0 ? (
            <p className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
              {isInconclusive
                ? 'Insufficient visual evidence to screen for diseases from these photographs.'
                : 'No major visible disease indicators detected in the submitted photographs.'}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {report.majorPossibleDiseases.map((disease, idx) => (
                <div key={idx} className="space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/25 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-900">{disease.diseaseName}</div>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${getConfidenceStyle(
                        disease.likelihood
                      )}`}
                    >
                      Likelihood: {disease.likelihood}
                    </span>
                  </div>

                  {disease.symptoms.length > 0 && (
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                        Symptoms Observed
                      </div>
                      <ul className="mt-0.5 list-disc pl-4 text-[11px] text-slate-700 space-y-0.5">
                        {disease.symptoms.map((s, si) => (
                          <li key={si}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {disease.causes.length > 0 && (
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-900">
                        Possible Causes
                      </div>
                      <ul className="mt-0.5 list-disc pl-4 text-[11px] text-amber-950/90 space-y-0.5">
                        {disease.causes.map((c, ci) => (
                          <li key={ci}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {disease.careGuidance && (
                    <p className="border-t border-amber-200/60 pt-1.5 text-[11px] text-slate-700">
                      <span className="font-semibold text-[#14532D]">Suggested care:</span> {disease.careGuidance}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Image Quality & Limitations */}
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 space-y-1.5">
        <div className="flex items-start gap-2">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
          <div className="space-y-1">
            <div>
              <span className="font-semibold text-slate-700">Image Quality:</span> {report.imageQualityNotes}
            </div>
            <div>
              <span className="font-semibold text-slate-700">AI Screening &amp; Scientific Limitations:</span>{' '}
              {report.analysisLimitations.join(' ')}
            </div>
            <div className="text-[11px] text-slate-500">
              Ordinary photographs cannot determine internal root health, soil nutrient composition, internal trunk decay, exact disease identity without sufficient evidence/testing, or actual physiological health percentages.
            </div>
          </div>
        </div>
      </div>

      {/* Overall Solution & Conclusion */}
      {report.overallSolutionConclusion && (
        <div className="rounded-lg border border-[#14532D]/30 bg-[#14532D]/[0.04] p-4">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#14532D]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            Overall Solution &amp; Conclusion
          </div>
          <p className="text-xs leading-relaxed text-slate-800 sm:text-[13px]">
            {report.overallSolutionConclusion}
          </p>
        </div>
      )}

      {assessment.notes && assessment.saved && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-4 py-2.5 text-xs text-emerald-950">
          <span className="font-semibold">Surveyor Notes:</span> {assessment.notes}
        </div>
      )}

      {/* Save Draft Controls */}
      {showSaveControls && onSave && (
        <div className="space-y-3 rounded-lg border border-[#14532D]/25 bg-emerald-50/40 p-4">
          <div className="text-xs font-semibold text-[#14532D]">Save Assessment to Permanent Tree History</div>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional field notes to store with this AI assessment..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
          />
          {!isInconclusive && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={createSurvey}
                onChange={(e) => setCreateSurvey(e.target.checked)}
                className="rounded border-slate-300 text-[#14532D] focus:ring-[#14532D]"
              />
              <span>Also log a linked survey observation with health score {assessment.health_score}/5</span>
            </label>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onDiscard && (
              <button
                type="button"
                onClick={onDiscard}
                disabled={saving || deleting}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Discard Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => onSave(notes, createSurvey)}
              disabled={saving || deleting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {saving ? 'Saving...' : 'Save Assessment'}
            </button>
          </div>
        </div>
      )}

      {/* Delete saved assessment (Admin only) */}
      {!showSaveControls && canDelete && onDelete && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {deleting ? 'Removing...' : 'Delete Assessment'}
          </button>
        </div>
      )}
    </div>
  );
};

export const AIHealthAnalysisPanel: React.FC<AIHealthAnalysisPanelProps> = ({
  tree,
  user,
  onDataChanged,
}) => {
  const [selectedPhotos, setSelectedPhotos] = useState<SelectedPhoto[]>([]);
  const [cameraCategory, setCameraCategory] = useState<TreeImageCategory | null>(null);
  const fallbackCameraInputRef = useRef<HTMLInputElement | null>(null);
  const fallbackCategoryRef = useRef<TreeImageCategory>('full_tree');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [stageLabel, setStageLabel] = useState('');

  const [draftAssessment, setDraftAssessment] = useState<AIHealthAssessment | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [history, setHistory] = useState<AIHealthAssessment[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetIdRef = useRef<string | null>(null);
  const urlsRef = useRef<string[]>([]);

  const canAnalyze = Boolean(user && ['admin', 'faculty', 'student'].includes(user.role));

  async function loadHistory() {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await apiFetch<{ assessments: AIHealthAssessment[] }>(
        `/api/trees/${tree.id}/ai-assessments`
      );
      setHistory(res.assessments || []);
    } catch (err: any) {
      setHistoryError(err?.message || 'Could not load previous AI assessments.');
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    loadHistory();
  }, [tree.id, user?.id]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      urlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      urlsRef.current = [];
    };
  }, []);

  async function addFilesForCategory(files: FileList | File[] | null, category: TreeImageCategory) {
    if (!files || files.length === 0) return;
    setUploadError(null);
    setNotice(null);

    const remainingSlots = MAX_IMAGES - selectedPhotos.length;
    if (remainingSlots <= 0) {
      setUploadError(`You can upload up to ${MAX_IMAGES} photographs per AI assessment.`);
      return;
    }

    setOptimizing(true);
    const incoming = Array.from(files);
    const nextPhotos: SelectedPhoto[] = [];
    const errors: string[] = [];

    try {
      for (const rawFile of incoming) {
        if (nextPhotos.length >= remainingSlots) {
          errors.push(`Limit reached (${MAX_IMAGES} photos maximum). Some files were skipped.`);
          break;
        }
        try {
          const optimized = await optimizeTreeImageForUpload(rawFile);
          if (!ALLOWED_TYPES.has(optimized.type)) {
            errors.push(`"${rawFile.name}" skipped — only JPEG, PNG, and WebP images are supported.`);
            continue;
          }
          if (optimized.size === 0 || optimized.size > MAX_FILE_BYTES) {
            errors.push(`"${rawFile.name}" skipped — each image must be between 1 byte and 5 MB.`);
            continue;
          }
          const previewUrl = URL.createObjectURL(optimized);
          urlsRef.current.push(previewUrl);
          nextPhotos.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            file: optimized,
            previewUrl,
            category,
          });
        } catch (err: any) {
          errors.push(err?.message || `"${rawFile.name}" could not be processed.`);
        }
      }

      if (errors.length > 0) setUploadError(errors.join(' '));
      if (nextPhotos.length > 0) setSelectedPhotos((prev) => [...prev, ...nextPhotos]);
    } finally {
      setOptimizing(false);
    }
  }

  function removePhoto(id: string) {
    setSelectedPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
        urlsRef.current = urlsRef.current.filter((u) => u !== target.previewUrl);
      }
      return prev.filter((p) => p.id !== id);
    });
  }

  function updatePhotoCategory(id: string, category: TreeImageCategory) {
    setSelectedPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, category } : p)));
  }

  function triggerReplace(id: string) {
    replaceTargetIdRef.current = id;
    replaceInputRef.current?.click();
  }

  async function handleReplaceSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const rawFile = e.target.files?.[0];
    const targetId = replaceTargetIdRef.current;
    e.target.value = '';
    if (!rawFile || !targetId) return;

    setOptimizing(true);
    try {
      const file = await optimizeTreeImageForUpload(rawFile);
      if (!ALLOWED_TYPES.has(file.type)) {
        setUploadError(`"${rawFile.name}" must be a JPEG, PNG, or WebP image.`);
        return;
      }
      if (file.size === 0 || file.size > MAX_FILE_BYTES) {
        setUploadError(`"${rawFile.name}" must be under 5 MB.`);
        return;
      }

      setUploadError(null);
      const nextUrl = URL.createObjectURL(file);
      urlsRef.current.push(nextUrl);

      setSelectedPhotos((prev) =>
        prev.map((p) => {
          if (p.id !== targetId) return p;
          URL.revokeObjectURL(p.previewUrl);
          urlsRef.current = urlsRef.current.filter((u) => u !== p.previewUrl);
          return { ...p, file, previewUrl: nextUrl };
        })
      );
    } catch (err: any) {
      setUploadError(err?.message || `"${rawFile.name}" could not be processed.`);
    } finally {
      setOptimizing(false);
    }
  }

  function runAnalyzeTree() {
    if (selectedPhotos.length === 0) {
      setUploadError('Please select at least one photograph before running AI analysis.');
      return;
    }

    setAnalyzing(true);
    setUploadError(null);
    setNotice(null);
    setUploadPct(0);
    setStageLabel('Uploading photographs securely...');

    const formData = new FormData();
    selectedPhotos.forEach((p) => formData.append('photos', p.file));
    formData.append(
      'categories',
      JSON.stringify(selectedPhotos.map((p) => p.category))
    );

    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl(`/api/trees/${tree.id}/ai-analyze`));
    const token = getAuthToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        setUploadPct(pct);
        if (pct >= 100) {
          setStageLabel('Analyzing all angles together with Gemini Vision...');
        }
      }
    };

    xhr.onload = () => {
      setAnalyzing(false);
      setUploadPct(100);
      setStageLabel('');
      let parsed: any = null;
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        // handled below
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed?.assessment) {
        setDraftAssessment(parsed.assessment);
        setNotice('Analysis complete. Review the report below and click "Save Assessment" to record it permanently.');
        // Clear selection queue now that images are safely stored in MongoDB GridFS
        selectedPhotos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
        urlsRef.current = [];
        setSelectedPhotos([]);
      } else {
        setUploadError(parsed?.error || `Analysis failed (${xhr.status}). Please try again.`);
      }
    };

    xhr.onerror = () => {
      setAnalyzing(false);
      setStageLabel('');
      setUploadError('Network error during upload. Check your connection and try again.');
    };

    xhr.send(formData);
  }

  async function handleSaveAssessment(notes: string, createSurvey: boolean) {
    if (!draftAssessment) return;
    setSaving(true);
    setUploadError(null);
    try {
      const res = await apiFetch<{ assessment: AIHealthAssessment }>(
        `/api/trees/${tree.id}/ai-assessments/${encodeURIComponent(draftAssessment.assessment_key)}/save`,
        {
          method: 'POST',
          body: JSON.stringify({ notes, create_survey: createSurvey }),
        }
      );
      setDraftAssessment(null);
      setExpandedKey(res.assessment.assessment_key);
      setNotice('AI health assessment saved permanently to MongoDB Atlas.');
      await loadHistory();
      onDataChanged();
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to save assessment.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDiscardDraft() {
    if (!draftAssessment) return;
    setDeletingKey(draftAssessment.assessment_key);
    try {
      await apiFetch(
        `/api/trees/${tree.id}/ai-assessments/${encodeURIComponent(draftAssessment.assessment_key)}`,
        { method: 'DELETE' }
      );
      setDraftAssessment(null);
      setNotice('Draft assessment discarded.');
    } catch (err: any) {
      setUploadError(err?.message || 'Could not discard draft.');
    } finally {
      setDeletingKey(null);
    }
  }

  async function handleDeleteSaved(assessmentKey: string) {
    setDeletingKey(assessmentKey);
    setUploadError(null);
    try {
      await apiFetch(
        `/api/trees/${tree.id}/ai-assessments/${encodeURIComponent(assessmentKey)}`,
        { method: 'DELETE' }
      );
      setHistory((prev) => prev.filter((a) => a.assessment_key !== assessmentKey));
      if (expandedKey === assessmentKey) setExpandedKey(null);
      setNotice('Saved assessment deleted.');
      onDataChanged();
    } catch (err: any) {
      setUploadError(err?.message || 'Could not delete assessment.');
    } finally {
      setDeletingKey(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Hidden replace input */}
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*"
        onChange={handleReplaceSelected}
        className="hidden"
      />

      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
          <span>{notice}</span>
        </div>
      )}

      {uploadError && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{uploadError}</span>
        </div>
      )}

      {/* Multi-angle Uploader */}
      {canAnalyze && !draftAssessment && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="min-w-0 flex-1">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ScanSearch className="h-4 w-4 text-[#14532D]" />
                AI-Based Tree Health Analysis ({tree.tree_code})
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                Upload or capture multiple photographs of <strong>this same tree</strong> from different angles. Large smartphone photos are optimized automatically before Gemini Vision screening.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setQrModalOpen(true)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#14532D]/30 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#14532D] hover:bg-emerald-100"
              >
                <QrCode className="h-3.5 w-3.5" />
                Open on Phone (QR)
              </button>
              <span className="font-mono text-xs text-slate-500">
                {selectedPhotos.length}/{MAX_IMAGES} photos
              </span>
            </div>
          </div>

          {optimizing && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs font-medium text-[#14532D]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Optimizing photo for fast mobile upload &amp; Gemini Vision analysis...
            </div>
          )}

          {/* 6 Category Upload Cards with both Rear Camera capture & Gallery/File upload */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {TREE_IMAGE_CATEGORIES.map((cat) => {
              const countInCat = selectedPhotos.filter((p) => p.category === cat.id).length;
              const disabled = analyzing || optimizing || selectedPhotos.length >= MAX_IMAGES;
              return (
                <div
                  key={cat.id}
                  className={`flex flex-col justify-between rounded-lg border border-dashed p-3.5 transition-colors ${
                    countInCat > 0
                      ? 'border-[#14532D]/50 bg-emerald-50/40'
                      : 'border-slate-300 bg-slate-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-slate-800">{cat.label}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{cat.hint}</div>
                    </div>
                    {countInCat > 0 ? (
                      <span className="rounded bg-[#14532D] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                        {countInCat}
                      </span>
                    ) : (
                      <Camera className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => setCameraCategory(cat.id)}
                      className="inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1 rounded-md border border-[#14532D]/30 bg-white px-2 py-1.5 text-[11px] font-semibold text-[#14532D] hover:bg-emerald-50 disabled:pointer-events-none disabled:opacity-50"
                    >
                      <Camera className="h-3 w-3 shrink-0" />
                      Take Photo
                    </button>

                    <label
                      className={`inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 ${
                        disabled ? 'pointer-events-none opacity-50' : ''
                      }`}
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      Upload
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={disabled}
                        onChange={(e) => {
                          addFilesForCategory(e.target.files, cat.id);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Preview Grid before submission */}
          {selectedPhotos.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Selected Photographs Preview ({selectedPhotos.length})
              </div>
              <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4">
                {selectedPhotos.map((photo) => (
                  <div
                    key={photo.id}
                    className="overflow-hidden rounded-lg border border-slate-200 bg-white"
                  >
                    <div className="relative">
                      <img
                        src={photo.previewUrl}
                        alt={getCategoryLabel(photo.category)}
                        className="h-32 w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removePhoto(photo.id)}
                        disabled={analyzing}
                        title="Remove photo"
                        className="absolute right-1.5 top-1.5 rounded-full bg-slate-900/75 p-1 text-white hover:bg-red-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="space-y-1.5 p-2">
                      <select
                        value={photo.category}
                        disabled={analyzing}
                        onChange={(e) =>
                          updatePhotoCategory(photo.id, e.target.value as TreeImageCategory)
                        }
                        className="w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-medium text-slate-700"
                      >
                        {TREE_IMAGE_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span className="truncate font-mono">
                          {(photo.file.size / 1024 / 1024).toFixed(2)} MB
                        </span>
                        <button
                          type="button"
                          onClick={() => triggerReplace(photo.id)}
                          disabled={analyzing}
                          className="inline-flex items-center gap-0.5 font-medium text-[#14532D] hover:underline"
                        >
                          <RefreshCw className="h-2.5 w-2.5" /> Replace
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Upload & Analysis Progress */}
          {analyzing && (
            <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
              <div className="flex items-center justify-between text-xs font-medium text-[#14532D]">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {stageLabel || 'Processing...'}
                </span>
                <span className="font-mono">{uploadPct}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-100">
                <div
                  className="h-full rounded-full bg-[#14532D] transition-all duration-300"
                  style={{ width: `${uploadPct}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-slate-500">
              AI screening highlights visible symptoms only and never replaces physical inspection by faculty or an arborist.
            </p>
            <button
              type="button"
              onClick={runAnalyzeTree}
              disabled={analyzing || selectedPhotos.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-[#14532D] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#166534] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {analyzing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Analyzing Tree...
                </>
              ) : (
                <>
                  <ScanSearch className="h-3.5 w-3.5" /> Analyze Tree
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Newly generated Draft Report waiting for Save */}
      {draftAssessment && (
        <AIReportCard
          assessment={draftAssessment}
          showSaveControls={true}
          saving={saving}
          deleting={deletingKey === draftAssessment.assessment_key}
          onSave={handleSaveAssessment}
          onDiscard={handleDiscardDraft}
          authKey={user?.id ?? null}
        />
      )}

      {/* Saved Historical AI Assessments */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Previous AI Health Assessments ({history.length})
          </h3>
          <span className="text-[11px] text-slate-500">Stored permanently in MongoDB Atlas</span>
        </div>

        {historyLoading ? (
          <div className="h-20 animate-pulse rounded-lg bg-slate-100" />
        ) : historyError ? (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>{historyError}</span>
          </div>
        ) : history.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
            No saved AI health assessments for {tree.tree_code} yet. Upload photographs above to run your first Gemini Vision screening.
          </p>
        ) : (
          <div className="space-y-3">
            {history.map((item) => {
              const isExpanded = expandedKey === item.assessment_key;
              const isInconclusive = item.assessment_outcome === 'inconclusive' || item.health_score === null;
              const hm = !isInconclusive && item.health_score !== null ? getHealthMeta(item.health_score) : null;

              return (
                <div
                  key={item.assessment_key}
                  className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50/40"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedKey(isExpanded ? null : item.assessment_key)}
                    className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-900">
                        {(item.assessed_at || '').slice(0, 10)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-600">{item.assessed_by_name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-500">{item.image_count} photo(s)</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-500">Confidence: {item.confidence_level}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: isInconclusive ? '#475569' : hm?.color || '#14532D' }}
                      >
                        {isInconclusive ? 'Inconclusive' : `${item.health_score}/5 · ${item.health_category}`}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="border-t border-slate-200 bg-white p-3">
                      <AIReportCard
                        assessment={item}
                        canDelete={user?.role === 'admin'}
                        deleting={deletingKey === item.assessment_key}
                        onDelete={() => handleDeleteSaved(item.assessment_key)}
                        authKey={user?.id ?? null}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <input
        ref={fallbackCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          addFilesForCategory(e.target.files, fallbackCategoryRef.current);
          e.target.value = '';
        }}
      />

      <CameraCaptureModal
        isOpen={cameraCategory !== null}
        categoryLabel={
          cameraCategory
            ? TREE_IMAGE_CATEGORIES.find((c) => c.id === cameraCategory)?.label
            : undefined
        }
        remainingSlots={Math.max(0, MAX_IMAGES - selectedPhotos.length)}
        onCapture={(file) => {
          if (cameraCategory) {
            addFilesForCategory([file], cameraCategory);
          }
        }}
        onFallbackUpload={() => {
          if (cameraCategory) {
            fallbackCategoryRef.current = cameraCategory;
          }
          fallbackCameraInputRef.current?.click();
        }}
        onClose={() => setCameraCategory(null)}
      />

      <MobileQRModal
        isOpen={qrModalOpen}
        treeId={tree.id}
        treeCode={tree.tree_code}
        onClose={() => setQrModalOpen(false)}
      />
    </div>
  );
};
