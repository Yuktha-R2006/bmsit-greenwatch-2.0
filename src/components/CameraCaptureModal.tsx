import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  VideoOff,
  X,
} from 'lucide-react';

interface CameraCaptureModalProps {
  isOpen: boolean;
  categoryLabel?: string;
  remainingSlots?: number;
  onCapture: (file: File) => void;
  onFallbackUpload?: () => void;
  onClose: () => void;
}

type ModalStage = 'permission' | 'starting' | 'live' | 'review' | 'error';

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  categoryLabel,
  remainingSlots = 1,
  onCapture,
  onFallbackUpload,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [stage, setStage] = useState<ModalStage>('permission');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [errorKind, setErrorKind] = useState<'denied' | 'unsupported' | 'not_found' | 'other'>('other');
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const revokePreview = useCallback((url: string | null) => {
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
  }, []);

  const startCamera = useCallback(
    async (requestedFacing: 'environment' | 'user') => {
      stopStream();
      setErrorMessage('');
      setStage('starting');

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setErrorKind('unsupported');
        setErrorMessage(
          'Live webcam capture is not supported in this browser or context. You can upload a photo from your device instead.'
        );
        setStage('error');
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: requestedFacing },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          });
        } catch {
          // Fallback without resolution/facingMode constraints for older webcams
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        streamRef.current = stream;

        // Detect whether device has more than one video input (e.g., front + back cameras)
        if (navigator.mediaDevices.enumerateDevices) {
          navigator.mediaDevices
            .enumerateDevices()
            .then((devices) => {
              const videoInputs = devices.filter((d) => d.kind === 'videoinput');
              setHasMultipleCameras(videoInputs.length > 1);
            })
            .catch(() => {});
        }

        setStage('live');
      } catch (err: any) {
        stopStream();
        const name = err?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setErrorKind('denied');
          setErrorMessage(
            'Camera access was blocked. Please click the camera or lock icon in your browser address bar, allow camera access, and try again.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setErrorKind('not_found');
          setErrorMessage(
            'No webcam or camera device was detected on this device. Connect a camera or upload a photo file instead.'
          );
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setErrorKind('other');
          setErrorMessage(
            'Your camera appears to be in use by another app or tab. Close other video apps and click Try Again.'
          );
        } else {
          setErrorKind('other');
          setErrorMessage(
            err?.message || 'Could not start the camera. You can retry or upload a photo file instead.'
          );
        }
        setStage('error');
      }
    },
    [stopStream]
  );

  // Attach active MediaStream to video element whenever entering 'live' stage
  useEffect(() => {
    if (stage === 'live' && videoRef.current && streamRef.current) {
      const video = videoRef.current;
      video.srcObject = streamRef.current;
      video.play().catch(() => {});
    }
  }, [stage]);

  // Reset state when opening; clean up tracks & object URLs on close/unmount
  useEffect(() => {
    if (isOpen) {
      setStage('permission');
      setErrorMessage('');
      setCapturedBlob(null);
      setCapturedCount(0);
      setCapturedPreviewUrl((prev) => {
        revokePreview(prev);
        return null;
      });
    } else {
      stopStream();
      setCapturedPreviewUrl((prev) => {
        revokePreview(prev);
        return null;
      });
    }
    return () => {
      stopStream();
    };
  }, [isOpen, stopStream, revokePreview]);

  // Close cleanly on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopStream();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, stopStream, onClose]);

  if (!isOpen) return null;

  function handleAllowAndOpen() {
    startCamera(facingMode);
  }

  function handleSwitchCamera() {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    startCamera(next);
  }

  function handleSnapPhoto() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    if (width === 0 || height === 0) return;

    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Draw un-mirrored real image so text/tags are never reversed
    ctx.drawImage(video, 0, 0, width, height);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        setCapturedBlob(blob);
        setCapturedPreviewUrl((prev) => {
          revokePreview(prev);
          return URL.createObjectURL(blob);
        });
        setStage('review');
      },
      'image/jpeg',
      0.92
    );
  }

  function buildCapturedFile(): File | null {
    if (!capturedBlob) return null;
    const safeCat = (categoryLabel || 'tree')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    return new File([capturedBlob], `camera_${safeCat || 'tree'}_${Date.now()}.jpg`, {
      type: 'image/jpeg',
    });
  }

  function handleUsePhoto(closeAfter: boolean) {
    const file = buildCapturedFile();
    if (!file) return;
    const canKeepOpen = !closeAfter && remainingSlots > 1;
    onCapture(file);
    setCapturedCount((prev) => prev + 1);
    setCapturedBlob(null);
    setCapturedPreviewUrl((prev) => {
      revokePreview(prev);
      return null;
    });

    if (!canKeepOpen) {
      stopStream();
      onClose();
    } else {
      setStage('live');
    }
  }

  function handleRetake() {
    setCapturedBlob(null);
    setCapturedPreviewUrl((prev) => {
      revokePreview(prev);
      return null;
    });
    if (streamRef.current && streamRef.current.active) {
      setStage('live');
    } else {
      startCamera(facingMode);
    }
  }

  function handleCloseModal() {
    stopStream();
    onClose();
  }

  function handleFallbackClick() {
    stopStream();
    onFallbackUpload?.();
    onClose();
  }

  const canAddMoreAfterThis = remainingSlots > 1;

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-modal-title"
      onClick={handleCloseModal}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-[#14532D]">
              <Camera className="h-4 w-4" />
            </div>
            <div>
              <h3 id="camera-modal-title" className="text-sm font-semibold text-slate-900">
                {categoryLabel ? `Capture Photo — ${categoryLabel}` : 'Take Tree Photo'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {stage === 'permission'
                  ? 'Camera permission required before opening webcam'
                  : stage === 'starting'
                    ? 'Waiting for browser webcam permission...'
                    : stage === 'live'
                      ? 'Frame the tree clearly and tap the shutter button'
                      : stage === 'review'
                        ? 'Preview captured photo before adding'
                        : 'Unable to open camera'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseModal}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="Close camera"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {/* STAGE 1: Explicit Webcam Access Prompt */}
          {stage === 'permission' && (
            <div className="flex flex-col items-center space-y-4 py-4 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 text-[#14532D] ring-4 ring-emerald-100/70">
                <ShieldCheck className="h-8 w-8" />
              </div>
              <div className="max-w-sm space-y-1.5">
                <h4 className="text-base font-semibold text-slate-900">
                  Allow Access to Your Camera / Webcam?
                </h4>
                <p className="text-xs leading-relaxed text-slate-600">
                  This app needs permission to use your webcam or phone camera so you can capture live photos of the tree for inventory logging and Gemini Vision health analysis. Your browser will ask you to confirm access next.
                </p>
              </div>

              <div className="flex w-full max-w-sm flex-col gap-2 pt-2 sm:flex-row">
                <button
                  type="button"
                  onClick={handleAllowAndOpen}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#14532D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#166534]"
                >
                  <Camera className="h-4 w-4" />
                  Allow Camera &amp; Open
                </button>
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>

              {onFallbackUpload && (
                <button
                  type="button"
                  onClick={handleFallbackClick}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 underline-offset-2 hover:text-[#14532D] hover:underline"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Or choose an existing photo file instead
                </button>
              )}
            </div>
          )}

          {/* STAGE 2: Starting / Waiting for Browser Permission */}
          {stage === 'starting' && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-slate-50 py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#14532D]" />
              <div className="space-y-1 px-4">
                <p className="text-sm font-semibold text-slate-800">
                  Requesting camera permission...
                </p>
                <p className="text-xs text-slate-500">
                  Click <strong>Allow</strong> in your browser&apos;s camera permission prompt to turn on the webcam.
                </p>
              </div>
            </div>
          )}

          {/* STAGE 3: Live Webcam Preview */}
          {stage === 'live' && (
            <div className="space-y-4">
              <div className="relative overflow-hidden rounded-xl bg-slate-950">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`aspect-video w-full object-cover ${
                    facingMode === 'user' ? 'scale-x-[-1]' : ''
                  }`}
                />
                {remainingSlots > 1 && (
                  <div className="absolute left-3 top-3 rounded-lg bg-slate-900/70 px-2.5 py-1 font-mono text-[11px] font-medium text-white">
                    {capturedCount > 0 ? `${capturedCount} added · ` : ''}
                    {remainingSlots} slot{remainingSlots === 1 ? '' : 's'} left
                  </div>
                )}
                {hasMultipleCameras && (
                  <button
                    type="button"
                    onClick={handleSwitchCamera}
                    className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-lg bg-slate-900/70 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-slate-900"
                    title="Switch front/back camera"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Switch
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSnapPhoto}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#14532D] px-6 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#166534]"
                >
                  <Camera className="h-4 w-4" />
                  Capture Photo
                </button>
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Flip Camera
                </button>
              </div>
            </div>
          )}

          {/* STAGE 4: Captured Photo Review */}
          {stage === 'review' && capturedPreviewUrl && (
            <div className="space-y-4">
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950">
                <img
                  src={capturedPreviewUrl}
                  alt="Captured tree preview"
                  className="aspect-video w-full object-contain"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleRetake}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retake
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  {canAddMoreAfterThis && (
                    <button
                      type="button"
                      onClick={() => handleUsePhoto(false)}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs font-semibold text-[#14532D] hover:bg-emerald-100"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Add &amp; Take Another
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleUsePhoto(true)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#14532D] px-5 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
                  >
                    <Check className="h-4 w-4" />
                    Use Photo
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STAGE 5: Error / Denied / No Camera */}
          {stage === 'error' && (
            <div className="flex flex-col items-center space-y-4 py-4 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-700 ring-4 ring-amber-100/70">
                {errorKind === 'not_found' || errorKind === 'unsupported' ? (
                  <VideoOff className="h-7 w-7" />
                ) : (
                  <AlertTriangle className="h-7 w-7" />
                )}
              </div>
              <div className="max-w-sm space-y-1.5">
                <h4 className="text-sm font-semibold text-slate-900">
                  {errorKind === 'denied'
                    ? 'Camera Permission Blocked'
                    : errorKind === 'not_found'
                      ? 'No Camera Found'
                      : 'Camera Unavailable'}
                </h4>
                <p className="text-xs leading-relaxed text-slate-600">{errorMessage}</p>
              </div>
              <div className="flex w-full max-w-sm flex-wrap items-center justify-center gap-2 pt-1">
                {errorKind !== 'unsupported' && (
                  <button
                    type="button"
                    onClick={() => startCamera(facingMode)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Try Again
                  </button>
                )}
                {onFallbackUpload && (
                  <button
                    type="button"
                    onClick={handleFallbackClick}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload Photo File
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {/* Hidden canvas used to capture frames from video stream */}
          <canvas ref={canvasRef} className="hidden" />
        </div>
      </div>
    </div>
  );
};
