import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Modal, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { theme } from "../../src/theme";
import { api, resolveMediaUrl } from "../../src/api";
import { useI18n } from "@/src/i18n";
import { FileUploadStatus } from "@/src/components/FileUploadStatus";
import { UPLOAD_EXTENSIONS, uploadErrorMessage, validateUploadFile } from "@/src/uploadPolicy";
import MediaComposer from "@/src/messenger/MediaComposer";
import { MediaLightbox, useMediaLightbox } from "@/src/components/MediaLightbox";

type Pricing = {
  price_per_day: number;
  currency: string;
  available_durations: number[];
  configured: boolean;
};

type Step = 1 | 2 | 3 | 4;
type AdMediaKind = "cover" | "video";

type UploadSession = {
  id: string;
  chunk_size: number;
  chunk_count: number;
  uploaded_chunks: number[];
  completed: boolean;
};

type UploadedMedia = {
  url: string;
  filename: string;
  size: number;
  content_type: string;
};

async function uploadFingerprint(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) return "";
  try {
    const sampleSize = Math.min(file.size, 64 * 1024);
    const first = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
    const last = file.size > sampleSize
      ? new Uint8Array(await file.slice(file.size - sampleSize).arrayBuffer())
      : first;
    const sample = new Uint8Array(first.length + last.length);
    sample.set(first);
    sample.set(last, first.length);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", sample);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

type PlatformCountry = { code: string; name: string };

function AdCreateScreenInner() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{ type?: string }>();
  const mediaType: "video" | "poster" = params.type === "poster" ? "poster" : "video";
  const [step, setStep] = useState<Step>(1);
  const [adId, setAdId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Step 1
  const [title, setTitle] = useState("");
  const [coverUrl, setCoverUrl] = useState<string>("");
  const [videoUrl, setVideoUrl] = useState<string>("");
  const [description, setDescription] = useState("");
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [coverUpload, setCoverUpload] = useState<{ file: File; status: string; progress: number | null; error?: string | null; canRetry?: boolean } | null>(null);
  const [videoUpload, setVideoUpload] = useState<{ file: File; status: string; progress: number | null; error?: string | null; canRetry?: boolean } | null>(null);
  const coverInput = useRef<HTMLInputElement | null>(null);
  const videoInput = useRef<HTMLInputElement | null>(null);
  const [editingMedia, setEditingMedia] = useState<{ file: File; kind: AdMediaKind } | null>(null);
  const mediaEditorFiles = useMemo(() => editingMedia ? [editingMedia.file] : [], [editingMedia]);
  const mediaLightbox = useMediaLightbox();

  // Step 2
  const [countries, setCountries] = useState<string[]>([]);
  const [availableCountries, setAvailableCountries] = useState<PlatformCountry[]>([]);
  const [countryLoadError, setCountryLoadError] = useState("");
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const [pendingCountries, setPendingCountries] = useState<string[]>([]);
  const [countryQuery, setCountryQuery] = useState("");
  const [ageMin, setAgeMin] = useState("18");
  const [ageMax, setAgeMax] = useState("55");
  const [gender, setGender] = useState<"male" | "female" | "both">("both");

  // Step 3
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [manualDurationMode, setManualDurationMode] = useState(false);
  const [manualDuration, setManualDuration] = useState("");
  const [ashtecEnabled, setAshtecEnabled] = useState<boolean>(false);
  const [cryptoEnabled, setCryptoEnabledLocal] = useState<boolean>(true);

  const loadPlatformCountries = useCallback(async () => {
    try {
      const config = await api.get<{ countries: PlatformCountry[] }>("/config", { auth: false });
      const list = Array.isArray(config.countries) ? config.countries : [];
      if (!list.length) throw new Error("La liste des pays est vide.");
      setAvailableCountries(list);
      setCountryLoadError("");
    } catch {
      setCountryLoadError("Impossible de charger la liste complète des pays.");
    }
  }, []);

  useEffect(() => { void loadPlatformCountries(); }, [loadPlatformCountries]);

  useEffect(() => {
    (async () => {
      try {
        const catalog = await api.get<any>("/payments/activation-catalog");
        const operators = (catalog.countries || []).flatMap((c: any) => c.operators || []);
        setAshtecEnabled(operators.some((o: any) => !["izichange", "biztranspay_crypto"].includes(o.gateway)));
        setCryptoEnabledLocal(operators.some((o: any) => ["izichange", "biztranspay_crypto"].includes(o.gateway)));
      } catch {}
    })();
  }, []);

  useEffect(() => {
    (async () => {
      try { setPricing(await api.get<Pricing>("/ads/pricing")); } catch {}
    })();
  }, []);

  const filteredPlatformCountries = useMemo(() => {
    const query = countryQuery.trim().toLocaleLowerCase();
    if (!query) return availableCountries;
    return availableCountries.filter(country =>
      `${country.name} ${country.code}`.toLocaleLowerCase().includes(query),
    );
  }, [availableCountries, countryQuery]);
  const selectedCountryNames = countries
    .map(code => availableCountries.find(country => country.code === code)?.name || code)
    .slice(0, 2);
  const openCountryPicker = () => {
    setPendingCountries(countries);
    setCountryQuery("");
    setCountryPickerOpen(true);
  };
  const togglePendingCountry = (code: string) => {
    setPendingCountries(current =>
      current.includes(code) ? current.filter(item => item !== code) : [...current, code],
    );
  };

  const uploadFile = async (f: File, kind: "cover" | "video") => {
    const setUploading = kind === "cover" ? setUploadingCover : setUploadingVideo;
    const setUpload = kind === "cover" ? setCoverUpload : setVideoUpload;
    const accepted = kind === "cover" ? UPLOAD_EXTENSIONS.user.image : UPLOAD_EXTENSIONS.user.video;
    setUpload({ file: f, status: "Préparation du transfert…", progress: null });
    const validationError = validateUploadFile(f, accepted);
    if (validationError) {
      setUpload({ file: f, status: "Import refusé", progress: null, error: validationError, canRetry: false });
      return;
    }
    setUploading(true);
    try {
      const session = await api.post<UploadSession>("/user/uploads/sessions", {
        filename: f.name,
        size: f.size,
        last_modified: Math.max(0, Math.floor(f.lastModified || 0)),
        fingerprint: await uploadFingerprint(f),
        kind: kind === "cover" ? "image" : "video",
      });
      const completed = new Set(session.uploaded_chunks || []);
      let completedBytes = [...completed].reduce((total, index) =>
        total + Math.min(session.chunk_size, f.size - index * session.chunk_size), 0);
      const updateProgress = (activeChunkBytes = 0) => {
        const progress = Math.min(99, Math.floor(((completedBytes + activeChunkBytes) / f.size) * 100));
        setUpload({ file: f, status: `Envoi ${progress} %`, progress });
      };
      updateProgress();

      if (!session.completed) {
        for (let index = 0; index < session.chunk_count; index += 1) {
          if (completed.has(index)) continue;
          const start = index * session.chunk_size;
          const chunk = f.slice(start, Math.min(f.size, start + session.chunk_size));
          let lastError: any;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              await api.uploadChunk(
                `/user/uploads/sessions/${session.id}/chunks/${index}`,
                chunk,
                loaded => updateProgress(loaded),
              );
              lastError = null;
              break;
            } catch (error: any) {
              lastError = error;
              if (error?.status && error.status < 500) break;
              if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
            }
          }
          if (lastError) throw lastError;
          completedBytes += chunk.size;
          updateProgress();
        }
      }

      setUpload({ file: f, status: "Finalisation sur le serveur…", progress: 99 });
      const result = await api.post<UploadedMedia>(`/user/uploads/sessions/${session.id}/complete`);
      if (kind === "cover") setCoverUrl(result.url); else setVideoUrl(result.url);
      setUpload({ file: f, status: "Importé sur le serveur", progress: 100 });
    } catch (error: any) {
      setUpload({
        file: f,
        status: "Échec de l’import",
        progress: null,
        error: uploadErrorMessage(error, "Échec de l’import."),
        canRetry: ![400, 413, 415, 422].includes(error?.status),
      });
    } finally { setUploading(false); }
  };

  const confirmMediaEdit = async (files: File[]) => {
    const current = editingMedia;
    const editedFile = files[0];
    setEditingMedia(null);
    if (current && editedFile) void uploadFile(editedFile, current.kind);
  };

  const submitStep1 = async () => {
    if (!title.trim() || !coverUrl || !description.trim() || (mediaType === "video" && !videoUrl)) {
      if (typeof window !== "undefined") window.alert("Veuillez renseigner le nom, la description et les médias requis.");
      return;
    }
    setSaving(true);
    try {
      const r = await api.post<{ id: string }>("/ads", {
        title: title.trim(),
        cover_image_url: coverUrl,
        video_url: mediaType === "video" ? videoUrl : null,
        description: description.trim(),
        media_type: mediaType,
      });
      setAdId(r.id);
      setStep(2);
    } catch (e: any) {
      if (typeof window !== "undefined") window.alert(`Échec : ${e?.detail || "impossible d’enregistrer la publicité."}`);
    } finally { setSaving(false); }
  };

  const submitStep2 = async () => {
    if (!adId) return;
    if (countries.length === 0) {
      if (typeof window !== "undefined") window.alert(t("ads.select_country"));
      return;
    }
    const mn = parseInt(ageMin, 10); const mx = parseInt(ageMax, 10);
    if (Number.isNaN(mn) || Number.isNaN(mx) || mx < mn) {
      if (typeof window !== "undefined") window.alert(t("ads.invalid_age"));
      return;
    }
    setSaving(true);
    try {
      await api.put(`/ads/${adId}/audience`, {
        target_countries: countries,
        target_age_min: mn,
        target_age_max: mx,
        target_gender: gender,
      });
      setStep(3);
    } catch (e: any) {
      if (typeof window !== "undefined") window.alert(`Échec : ${e?.detail || "impossible d’enregistrer l’audience."}`);
    } finally { setSaving(false); }
  };

  const submitStep3 = async () => {
    if (!adId || !duration) return;
    setSaving(true);
    try {
      await api.put(`/ads/${adId}/duration`, { duration_days: duration });
      await api.post(`/ads/${adId}/publish`);
      setStep(4);
    } catch (e: any) {
      if (typeof window !== "undefined") window.alert(`Échec : ${e?.detail || "impossible de publier la publicité."}`);
    } finally { setSaving(false); }
  };

  // Payment state (step 4).
  type PayInit = {
    method: "crypto";
    reference: string;
    // Crypto
    deposit_address?: string;
    amount_to_send?: string | number;
    coin?: string;
    network?: string;
    usdt_amount?: number;
    xof_amount?: number;
  };
  const [payInit, setPayInit] = useState<PayInit | null>(null);
  const [payErr, setPayErr] = useState<string | null>(null);
  const [adStatus, setAdStatus] = useState<string>("pending_payment");

  const startPayment = async () => {
    if (!adId) return;
    router.push({
      pathname: "/(app)/purchase-payment" as any,
      params: {
        kind: "ads", target_id: adId, amount: String(pricing?.price_per_day && duration ? pricing.price_per_day * duration : 0),
        title: t("ads.payment_title"), return_to: "/(app)/campaign-history",
      },
    });
  };

  const copyAddr = async () => {
    if (!payInit?.deposit_address) return;
    try {
      if (typeof navigator !== "undefined" && (navigator as any).clipboard) {
        await (navigator as any).clipboard.writeText(payInit.deposit_address);
      }
      if (typeof window !== "undefined") window.alert(t("ads.copied"));
    } catch { /* noop */ }
  };

  // Poll ad status every 4s while on step 4 with a payment initiated.
  useEffect(() => {
    if (step !== 4 || !adId || !payInit) return;
    const iv = setInterval(async () => {
      try {
        const r = await api.get<any>(`/ads/${adId}`);
        const s = r?.status || "";
        setAdStatus(s);
        if (s && s !== "pending_payment") {
          clearInterval(iv);
          if (typeof window !== "undefined") {
            window.alert(t("ads.payment_confirmed"));
          }
          router.replace("/(app)/ads" as any);
        }
      } catch { /* ignore */ }
    }, 4000);
    return () => clearInterval(iv);
  }, [step, adId, payInit, router]);


  const totalPrice = duration && pricing ? pricing.price_per_day * duration : 0;
  const availableDurations = useMemo(
    () => [...new Set([...(pricing?.available_durations || []), 20, 25, 30, 35])]
      .filter(days => Number.isInteger(days) && days >= 2 && days <= 365)
      .sort((a, b) => a - b),
    [pricing],
  );

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} testID="adcreate-back">
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.title}>{t(mediaType === "poster" ? "ads.form_title_poster" : "ads.form_title_video")}</Text>
      </View>

      <View style={styles.stepper}>
        {[1, 2, 3, 4].map((n) => (
          <View key={n} style={[styles.stepDot, step >= n ? styles.stepDotActive : null]}>
            <Text style={[styles.stepText, step >= n ? { color: "#fff" } : null]}>{n}</Text>
          </View>
        ))}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        {step === 1 && (
          <>
            <Text style={styles.section}>{t("ads.info")}</Text>

            <View style={styles.labelRow}>
              <Ionicons name="text-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>Nom de la publicité</Text>
            </View>
            <TextInput
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              placeholder="Ex. Promotion de la nouvelle collection"
              maxLength={120}
              returnKeyType="next"
              testID="adcreate-title"
            />

            <View style={styles.labelRow}>
              <Ionicons name="image-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>{mediaType === "poster" ? "Affiche publicitaire" : "Image de couverture"}</Text>
            </View>
            {coverUrl ? (
              <TouchableOpacity
                style={styles.imagePreviewFrame}
                onPress={() => mediaLightbox.openAt(
                  [{ kind: "image", url: coverUrl }],
                  0,
                  { title: mediaType === "poster" ? "Affiche publicitaire" : "Image de couverture", description },
                )}
                activeOpacity={0.9}
                testID="adcreate-cover-preview"
                accessibilityRole="button"
                accessibilityLabel="Afficher l’image en plein écran"
              >
                <Image
                  source={{ uri: resolveMediaUrl(coverUrl) }}
                  style={styles.previewImage}
                  resizeMode="contain"
                />
                <View style={styles.previewAction} pointerEvents="none">
                  <Ionicons name="expand-outline" size={14} color="#fff" />
                  <Text style={styles.previewActionText}>Plein écran</Text>
                </View>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[styles.uploadBtn, uploadingCover && { opacity: 0.5 }]}
              onPress={() => coverInput.current?.click()}
              disabled={uploadingCover}
              testID="adcreate-cover-btn"
            >
              <Ionicons name={coverUrl ? "checkmark-circle" : "image-outline"} size={18} color="#fff" />
              <Text style={styles.uploadT}>{uploadingCover ? "Envoi…" : coverUrl ? "Remplacer" : (mediaType === "poster" ? "Importer l'affiche" : "Importer une image")}</Text>
            </TouchableOpacity>
            <Text style={styles.uploadInfo}>JPG, PNG, WebP ou GIF · sans plafond de taille, selon l’espace disponible sur le serveur.</Text>
            {coverUpload ? (
              <FileUploadStatus
                file={coverUpload.file}
                status={coverUpload.status}
                progress={coverUpload.progress}
                error={coverUpload.error}
                onRetry={coverUpload.canRetry ? () => void uploadFile(coverUpload.file, "cover") : undefined}
                testID="adcreate-cover-upload-status"
              />
            ) : null}
            {/* @ts-ignore RN Web */}
            <input ref={coverInput} type="file" accept={UPLOAD_EXTENSIONS.user.image.join(",")} style={{ display: "none" }}
              onChange={(e: any) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setEditingMedia({ file: f, kind: "cover" }); }} />

            {mediaType === "video" && (
              <>
                <View style={styles.labelRow}>
                  <Ionicons name="videocam-outline" size={16} color={theme.colors.primary} />
                  <Text style={styles.mediaLabel}>Vidéo publicitaire</Text>
                </View>
                {videoUrl ? (
                  <View style={styles.videoPreviewFrame}>
                    {Platform.OS === "web" ? (
                      // @ts-ignore raw web video for inline playback
                      <video
                        src={resolveMediaUrl(videoUrl)}
                        controls
                        playsInline
                        preload="metadata"
                        style={{ width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#071326" }}
                        aria-label="Aperçu de la vidéo publicitaire"
                      />
                    ) : (
                      <View style={styles.videoPreviewFallback}>
                        <Ionicons name="videocam-outline" size={36} color="#fff" />
                      </View>
                    )}
                    <TouchableOpacity
                      style={styles.fullscreenButton}
                      onPress={() => mediaLightbox.openAt(
                        [{ kind: "video", url: videoUrl }],
                        0,
                        { title: "Vidéo publicitaire", description },
                      )}
                      testID="adcreate-video-fullscreen"
                      accessibilityRole="button"
                      accessibilityLabel="Lire la vidéo en plein écran"
                    >
                      <Ionicons name="expand-outline" size={18} color="#fff" />
                    </TouchableOpacity>
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[styles.uploadBtn, uploadingVideo && { opacity: 0.5 }]}
                  onPress={() => videoInput.current?.click()}
                  disabled={uploadingVideo}
                  testID="adcreate-video-btn"
                >
                  <Ionicons name={videoUrl ? "checkmark-circle" : "videocam-outline"} size={18} color="#fff" />
                  <Text style={styles.uploadT}>{uploadingVideo ? t("ads.uploading") : videoUrl ? t("ads.replace") : t("ads.import_video")}</Text>
                </TouchableOpacity>
                <Text style={styles.uploadInfo}>MP4, MOV, WebM ou M4V · sans plafond de taille, selon l’espace disponible sur le serveur.</Text>
                {videoUpload ? (
                  <FileUploadStatus
                    file={videoUpload.file}
                    status={videoUpload.status}
                    progress={videoUpload.progress}
                    error={videoUpload.error}
                    onRetry={videoUpload.canRetry ? () => void uploadFile(videoUpload.file, "video") : undefined}
                    testID="adcreate-video-upload-status"
                  />
                ) : null}
                {/* @ts-ignore RN Web */}
                <input ref={videoInput} type="file" accept={UPLOAD_EXTENSIONS.user.video.join(",")} style={{ display: "none" }}
                  onChange={(e: any) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) setEditingMedia({ file: f, kind: "video" }); }} />
              </>
            )}
            <View style={styles.labelRow}>
              <Ionicons name="document-text-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>Description</Text>
            </View>
            <TextInput
              style={styles.textarea}
              placeholder={t("ads.description_placeholder")}
              value={description}
              onChangeText={setDescription}
              multiline
              numberOfLines={4}
              testID="adcreate-description"
            />

            <TouchableOpacity style={styles.next} onPress={submitStep1} disabled={saving} testID="adcreate-step1-next">
              {saving ? <ActivityIndicator color="#fff" /> : <><Text style={styles.nextT}>Suivant</Text><Ionicons name="arrow-forward" size={18} color="#fff" /></>}
            </TouchableOpacity>
          </>
        )}

        {step === 2 && (
          <>
            <Text style={styles.section}>Audience ciblée</Text>

            <View style={styles.labelRow}>
              <Ionicons name="globe-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>Pays ciblés</Text>
            </View>
            <TouchableOpacity
              style={styles.countryField}
              onPress={openCountryPicker}
              testID="adcreate-country-picker-open"
              accessibilityRole="button"
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.countryFieldTitle}>
                  {countries.length ? selectedCountryNames.join(", ") : "Sélectionner les pays"}
                  {countries.length > 2 ? ` +${countries.length - 2}` : ""}
                </Text>
                <Text style={styles.countryFieldSub}>
                  {countries.length ? `${countries.length} pays sélectionné${countries.length > 1 ? "s" : ""}` : "Choisissez les pays qui verront cette publicité."}
                </Text>
              </View>
              <Ionicons name="chevron-down" size={20} color={theme.colors.textSecondary} />
            </TouchableOpacity>

            <View style={styles.labelRow}>
              <Ionicons name="calendar-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>Tranche d’âge</Text>
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <TextInput style={styles.input} keyboardType="numeric" value={ageMin} onChangeText={setAgeMin} placeholder="Min (13-99)" testID="adcreate-age-min" />
              </View>
              <View style={{ flex: 1 }}>
                <TextInput style={styles.input} keyboardType="numeric" value={ageMax} onChangeText={setAgeMax} placeholder="Max (13-99)" testID="adcreate-age-max" />
              </View>
            </View>

            <View style={styles.labelRow}>
              <Ionicons name="people-outline" size={16} color={theme.colors.primary} />
              <Text style={styles.mediaLabel}>Genre</Text>
            </View>
            <View style={styles.chipRow}>
              {(["male", "female", "both"] as const).map((g) => {
                const on = gender === g;
                const labels = { male: t("ads.gender_male"), female: t("ads.gender_female"), both: t("ads.gender_both") };
                const icons = {
                  male: "gender-male",
                  female: "gender-female",
                  both: "gender-male-female",
                } as const;
                return (
                  <TouchableOpacity key={g} style={[styles.chip, styles.genderChip, on && styles.chipOn]} onPress={() => setGender(g)} testID={`adcreate-gender-${g}`}>
                    <MaterialCommunityIcons name={icons[g]} size={16} color={on ? "#fff" : theme.colors.primary} />
                    <Text style={[styles.chipT, on && { color: "#fff" }]}>{labels[g]}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity style={styles.next} onPress={submitStep2} disabled={saving} testID="adcreate-step2-next">
              {saving ? <ActivityIndicator color="#fff" /> : <><Text style={styles.nextT}>Suivant</Text><Ionicons name="arrow-forward" size={18} color="#fff" /></>}
            </TouchableOpacity>
          </>
        )}

        {step === 3 && (
          <>
            <Text style={styles.section}>{t("ads.duration_pricing")}</Text>
            {!pricing || !pricing.configured ? (
                <Text style={styles.warn}>La tarification n'est pas encore configurée par l'administrateur. Réessayez plus tard.</Text>
            ) : (
              <>
                <View style={styles.labelRow}>
                  <Ionicons name="time-outline" size={16} color={theme.colors.primary} />
                  <Text style={styles.mediaLabel}>Choisissez la durée de diffusion</Text>
                </View>
                <View style={styles.chipRow}>
                  {availableDurations.map((d) => {
                    const on = duration === d;
                    return (
                      <TouchableOpacity
                        key={d}
                        style={[styles.chip, on && styles.chipOn]}
                        onPress={() => { setManualDurationMode(false); setManualDuration(""); setDuration(d); }}
                        testID={`adcreate-duration-${d}`}
                      >
                        <Text style={[styles.chipT, on && { color: "#fff" }]}>{d} jour{d > 1 ? "s" : ""}</Text>
                      </TouchableOpacity>
                    );
                  })}
                  <TouchableOpacity
                    style={[styles.chip, manualDurationMode && styles.chipOn]}
                    onPress={() => { setManualDurationMode(true); setManualDuration(""); setDuration(null); }}
                    testID="adcreate-duration-custom"
                  >
                    <Text style={[styles.chipT, manualDurationMode && { color: "#fff" }]}>Libre</Text>
                  </TouchableOpacity>
                </View>
                {manualDurationMode ? (
                  <View style={styles.manualDurationWrap}>
                    <Text style={styles.manualDurationLabel}>Nombre de jours</Text>
                    <TextInput
                      style={styles.input}
                      value={manualDuration}
                      onChangeText={value => {
                        const digits = value.replace(/\D/g, "").slice(0, 3);
                        setManualDuration(digits);
                        const days = Number(digits);
                        setDuration(digits && days >= 2 && days <= 365 ? days : null);
                      }}
                      keyboardType="number-pad"
                      maxLength={3}
                      placeholder="Saisir au moins 2 jours"
                      testID="adcreate-duration-custom-input"
                    />
                    <Text style={styles.uploadInfo}>Saisissez un nombre entier, minimum 2 jours.</Text>
                  </View>
                ) : null}
                {duration ? (
                  <View style={styles.priceBox} testID="adcreate-price-summary">
                    <Text style={styles.priceLbl}>{t("ads.duration")}</Text>
                    <Text style={styles.priceV}>{duration} jour{duration > 1 ? "s" : ""}</Text>
                    <Text style={styles.priceLbl}>Prix par jour</Text>
                    <Text style={styles.priceV}>{pricing.price_per_day} {pricing.currency}</Text>
                    <View style={styles.priceSep} />
                    <Text style={styles.priceLbl}>{t("ads.total_to_pay")}</Text>
                    <Text style={styles.priceTotal}>{totalPrice} {pricing.currency}</Text>
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[styles.next, !duration && { opacity: 0.5 }]}
                  disabled={!duration || saving}
                  onPress={submitStep3}
                  testID="adcreate-publish"
                >
                  {saving ? <ActivityIndicator color="#fff" /> : <><Ionicons name="rocket" size={18} color="#fff" /><Text style={styles.nextT}>Publier</Text></>}
                </TouchableOpacity>
              </>
            )}
          </>
        )}

        {step === 4 && (
          <View style={{ padding: 16, gap: 12 }}>
            <View style={{ alignItems: "center", gap: 6 }}>
              <Ionicons name="card" size={54} color={theme.colors.primary} />
              <Text style={styles.section}>💳 Paiement</Text>
              <Text style={styles.priceTotal}>{totalPrice} FCFA</Text>
            </View>

            {!payInit && (
              <>
                <Text style={{ textAlign: "center", color: theme.colors.textSecondary, marginBottom: 8 }}>
                  Choisissez votre mode de paiement.
                </Text>

                {/* Mobile Money option */}
                {ashtecEnabled && (
                <TouchableOpacity
                  style={[styles.next, { backgroundColor: "#0F172A", borderWidth: 2, borderColor: "#F59E0B" }]}
                  onPress={() => router.push({
                    pathname: "/(app)/purchase-payment" as any,
                    params: {
                      kind: "ads",
                      target_id: adId!,
                      amount: String(totalPrice),
                      title: t("ads.payment_title"),
                      return_to: "/(app)/campaign-history",
                    },
                  })}
                  testID="ad-pay-mobile-money"
                >
                  <Ionicons name="phone-portrait" size={18} color="#FBBF24" />
                  <Text style={[styles.nextT, { color: "#fff" }]}>⚡ Mobile Money</Text>
                </TouchableOpacity>
                )}

                {ashtecEnabled && cryptoEnabled && (
                  <Text style={{ textAlign: "center", color: theme.colors.textSecondary, marginVertical: 8, fontSize: 12 }}>
                    — ou —
                  </Text>
                )}

                {cryptoEnabled && (
                <TouchableOpacity
                  style={[styles.next, { backgroundColor: "#F59E0B" }, saving && { opacity: 0.6 }]}
                  onPress={() => startPayment()}
                  disabled={saving}
                  testID="ad-pay-crypto"
                >
                  {saving ? <ActivityIndicator color="#fff" /> : (
                    <><Ionicons name="logo-bitcoin" size={18} color="#fff" /><Text style={styles.nextT}>Payer en USDT (BEP20)</Text></>
                  )}
                </TouchableOpacity>
                )}
                {payErr ? (
                  <Text style={{ color: "#DC2626", textAlign: "center", marginTop: 8 }} testID="ad-pay-error">{payErr}</Text>
                ) : null}
                {!ashtecEnabled && !cryptoEnabled && (
                  <Text style={{ color: "#DC2626", textAlign: "center", marginTop: 8 }}>
                    Aucun moyen de paiement n'est actif actuellement. Contactez l'administrateur.
                  </Text>
                )}
              </>
            )}

            {payInit?.method === "crypto" && payInit.deposit_address && (
              <View style={{ gap: 10, padding: 12, backgroundColor: theme.colors.surface, borderRadius: 12 }}>
                <Text style={{ fontWeight: "800", color: theme.colors.textPrimary }}>
                  Envoyez {String(payInit.amount_to_send)} USDT (BEP20)
                </Text>
                <View style={{ alignItems: "center" }}>
                  {Platform.OS === "web" ? (
                    <Image
                      source={{ uri: `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(payInit.deposit_address)}` }}
                      style={{ width: 220, height: 220, backgroundColor: "#fff" }}
                      testID="ad-pay-qr"
                    />
                  ) : (
                    <View style={{ width: 220, height: 220, backgroundColor: "#F1F5F9", alignItems: "center", justifyContent: "center", borderRadius: 10 }}>
                      <Ionicons name="qr-code" size={60} color={theme.colors.primary} />
                    </View>
                  )}
                </View>
                <View style={{ padding: 10, backgroundColor: theme.colors.background, borderRadius: 10 }}>
                  <Text style={{ fontSize: 11, color: theme.colors.textSecondary, fontWeight: "700" }}>Adresse USDT BEP20</Text>
                  <Text selectable style={{ fontSize: 12, fontFamily: Platform.select({ web: "monospace", default: undefined }), color: theme.colors.textPrimary, marginTop: 4 }} testID="ad-pay-address">
                    {payInit.deposit_address}
                  </Text>
                </View>
                <TouchableOpacity style={styles.next} onPress={copyAddr} testID="ad-pay-copy">
                  <Ionicons name="copy" size={18} color="#fff" />
                  <Text style={styles.nextT}>Copier l'adresse</Text>
                </TouchableOpacity>
                <Text style={{ color: theme.colors.textSecondary, fontSize: 12, textAlign: "center" }}>
                  {payInit.xof_amount} FCFA = {payInit.usdt_amount} USDT · Envoyez UNIQUEMENT sur BEP20.
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: 12, textAlign: "center" }}>
                  {adStatus === "pending_payment" ? "En attente de la confirmation on-chain…" : `Statut : ${adStatus}`}
                </Text>
              </View>
            )}
          </View>
        )}
      </ScrollView>
      <Modal
        visible={countryPickerOpen}
        animationType="slide"
        onRequestClose={() => setCountryPickerOpen(false)}
        testID="adcreate-country-picker"
      >
        <SafeAreaView style={styles.countryModalRoot}>
          <View style={styles.countryModalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.countryModalTitle}>Pays ciblés</Text>
              <Text style={styles.countryModalSub}>Sélectionnez les pays qui pourront voir votre publicité.</Text>
            </View>
            <TouchableOpacity
              onPress={() => setCountryPickerOpen(false)}
              style={styles.countryModalClose}
              accessibilityRole="button"
              accessibilityLabel="Fermer la sélection des pays"
            >
              <Ionicons name="close" size={20} color={theme.colors.textPrimary} />
            </TouchableOpacity>
          </View>
          <View style={styles.countrySearch}>
            <Ionicons name="search-outline" size={18} color={theme.colors.textSecondary} />
            <TextInput
              value={countryQuery}
              onChangeText={setCountryQuery}
              placeholder="Rechercher un pays"
              style={styles.countrySearchInput}
              autoCapitalize="none"
              testID="adcreate-country-search"
            />
          </View>
          {countryLoadError ? (
            <View style={styles.countryLoadError}>
              <Text style={styles.countryErrorText}>{countryLoadError}</Text>
              <TouchableOpacity onPress={() => void loadPlatformCountries()} testID="adcreate-country-retry">
                <Text style={styles.countryRetry}>Réessayer</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          <ScrollView style={styles.countryList} keyboardShouldPersistTaps="handled">
            {filteredPlatformCountries.map(country => {
              const selected = pendingCountries.includes(country.code);
              return (
                <TouchableOpacity
                  key={country.code}
                  style={styles.countryOption}
                  onPress={() => togglePendingCountry(country.code)}
                  testID={`adcreate-country-option-${country.code}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.countryOptionName}>{country.name}</Text>
                    <Text style={styles.countryOptionCode}>{country.code}</Text>
                  </View>
                  <Ionicons
                    name={selected ? "radio-button-on" : "radio-button-off"}
                    size={22}
                    color={selected ? theme.colors.primary : theme.colors.textSecondary}
                  />
                </TouchableOpacity>
              );
            })}
            {!countryLoadError && filteredPlatformCountries.length === 0 ? (
              <Text style={styles.countryEmpty}>Aucun pays correspondant.</Text>
            ) : null}
          </ScrollView>
          <View style={styles.countryModalFooter}>
            <TouchableOpacity
              style={styles.countryCancel}
              onPress={() => setCountryPickerOpen(false)}
              testID="adcreate-country-cancel"
            >
              <Text style={styles.countryCancelText}>Annuler</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.countrySave, pendingCountries.length === 0 && styles.countrySaveDisabled]}
              disabled={pendingCountries.length === 0}
              onPress={() => {
                setCountries(pendingCountries);
                setCountryPickerOpen(false);
              }}
              testID="adcreate-country-save"
            >
              <Text style={styles.countrySaveText}>Enregistrer</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>
      <MediaComposer
        files={mediaEditorFiles}
        visible={!!editingMedia}
        allowViewOnce={false}
        allowAdditionalFiles={false}
        showCaption={false}
        videoOutputLimitBytes={null}
        confirmLabel="Appliquer"
        confirmAccessibilityLabel="Appliquer les modifications"
        onClose={() => setEditingMedia(null)}
        onConfirm={confirmMediaEdit}
      />
      <MediaLightbox
        open={mediaLightbox.open}
        slides={mediaLightbox.slides}
        index={mediaLightbox.index}
        onClose={mediaLightbox.close}
        onIndexChange={mediaLightbox.setIndex}
        title={mediaLightbox.title}
        description={mediaLightbox.description}
        testID="adcreate-media-lightbox"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingTop: 16, paddingBottom: 14,
    backgroundColor: theme.colors.primary,
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.2)",
    alignItems: "center", justifyContent: "center",
  },
  title: { color: "#fff", fontWeight: "900", fontSize: 16, flex: 1 },
  stepper: { flexDirection: "row", justifyContent: "center", gap: 8, paddingVertical: 10, backgroundColor: theme.colors.surface },
  stepDot: {
    width: 32, height: 32, borderRadius: 20,
    backgroundColor: theme.colors.border,
    alignItems: "center", justifyContent: "center",
  },
  stepDotActive: { backgroundColor: theme.colors.primary },
  stepText: { fontSize: 12, fontWeight: "900", color: theme.colors.textSecondary },
  section: { fontSize: 15, fontWeight: "900", color: theme.colors.textPrimary },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4 },
  mediaLabel: { fontSize: 12, fontWeight: "800", color: theme.colors.textPrimary },
  label: { fontSize: 12, fontWeight: "800", color: theme.colors.textPrimary, marginTop: 4 },
  countryField: {
    minHeight: 58, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.colors.surface,
    flexDirection: "row", alignItems: "center", gap: 12,
  },
  countryFieldTitle: { color: theme.colors.textPrimary, fontSize: 13, fontWeight: "800" },
  countryFieldSub: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 3 },
  manualDurationWrap: { gap: 6 },
  manualDurationLabel: { color: theme.colors.textPrimary, fontSize: 12, fontWeight: "800" },
  genderChip: { flexDirection: "row", alignItems: "center", gap: 6 },
  input: {
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 8, backgroundColor: theme.colors.surface, fontSize: 13,
  },
  textarea: {
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14,
    padding: 12, backgroundColor: theme.colors.surface, minHeight: 112, textAlignVertical: "top",
  },
  imagePreviewFrame: {
    width: "100%", height: 250, borderRadius: 18, overflow: "hidden",
    backgroundColor: "#071326", borderWidth: 1, borderColor: theme.colors.border,
    position: "relative",
  },
  previewImage: { width: "100%", height: "100%" },
  previewAction: {
    position: "absolute", right: 10, bottom: 10, flexDirection: "row",
    alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 7,
    borderRadius: 16, backgroundColor: "rgba(7,19,38,0.78)",
  },
  previewActionText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  videoPreviewFrame: {
    width: "100%", height: 228, borderRadius: 18, overflow: "hidden",
    backgroundColor: "#071326", borderWidth: 1, borderColor: theme.colors.border,
    position: "relative",
  },
  videoPreviewFallback: { flex: 1, alignItems: "center", justifyContent: "center" },
  fullscreenButton: {
    position: "absolute", right: 10, bottom: 10, width: 40, height: 40,
    borderRadius: 20, alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(7,19,38,0.78)",
  },
  uploadBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    backgroundColor: theme.colors.primary, borderRadius: 14, minHeight: 48,
    paddingHorizontal: 14, paddingVertical: 10, justifyContent: "center",
  },
  uploadT: { color: "#fff", fontWeight: "800", fontSize: 13 },
  uploadInfo: { fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, fontWeight: "600" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: 1, borderColor: theme.colors.border,
    borderRadius: 24, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: theme.colors.surface,
  },
  chipOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipT: { fontSize: 12, fontWeight: "700", color: theme.colors.textPrimary },
  next: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    backgroundColor: theme.colors.success, padding: 12, borderRadius: 12, marginTop: 8,
  },
  nextT: { color: "#fff", fontWeight: "900" },
  warn: { padding: 12, backgroundColor: theme.colors.warningBg, color: theme.colors.warning, borderRadius: 12 },
  priceBox: {
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12,
    backgroundColor: theme.colors.surface, padding: 12, gap: 4,
  },
  priceLbl: { fontSize: 11, color: theme.colors.textSecondary, marginTop: 4 },
  priceV: { fontSize: 14, fontWeight: "800", color: theme.colors.textPrimary },
  priceSep: { height: 1, backgroundColor: theme.colors.border, marginVertical: 6 },
  priceTotal: { fontSize: 22, fontWeight: "900", color: theme.colors.primary },
  countryModalRoot: { flex: 1, backgroundColor: theme.colors.background },
  countryModalHeader: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 18, paddingTop: 16, paddingBottom: 14,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  countryModalTitle: { color: theme.colors.textPrimary, fontSize: 18, fontWeight: "900" },
  countryModalSub: { color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 },
  countryModalClose: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center",
  },
  countrySearch: {
    marginHorizontal: 16, marginTop: 14, marginBottom: 8, minHeight: 46,
    flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12,
    borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface,
  },
  countrySearchInput: { flex: 1, color: theme.colors.textPrimary, fontSize: 14, paddingVertical: 9 },
  countryLoadError: { paddingHorizontal: 18, paddingVertical: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  countryErrorText: { color: theme.colors.danger, fontSize: 12, flex: 1 },
  countryRetry: { color: theme.colors.primary, fontSize: 12, fontWeight: "800", paddingLeft: 12 },
  countryList: { flex: 1, paddingHorizontal: 16 },
  countryOption: {
    minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  countryOptionName: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "700" },
  countryOptionCode: { color: theme.colors.textSecondary, fontSize: 11, marginTop: 2 },
  countryEmpty: { textAlign: "center", color: theme.colors.textSecondary, paddingVertical: 24, fontSize: 13 },
  countryModalFooter: {
    flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingVertical: 12,
    borderTopWidth: 1, borderTopColor: theme.colors.border, backgroundColor: theme.colors.background,
  },
  countryCancel: {
    flex: 1, minHeight: 46, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border,
    alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface,
  },
  countryCancelText: { color: theme.colors.textPrimary, fontSize: 14, fontWeight: "800" },
  countrySave: {
    flex: 1.4, minHeight: 46, borderRadius: 12, alignItems: "center", justifyContent: "center",
    backgroundColor: theme.colors.primary,
  },
  countrySaveDisabled: { opacity: 0.45 },
  countrySaveText: { color: "#fff", fontSize: 14, fontWeight: "900" },
});


import { FeatureGuard } from "@/src/components/FeatureGuard";

export default function AdCreateScreen() {
  const { t } = useI18n();
  return (
    <FeatureGuard featureKey="ads" title={t("ads.disabled_create")}>
      <AdCreateScreenInner />
    </FeatureGuard>
  );
}
