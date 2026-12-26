import React, { useEffect, useState } from "react";
import { Image, Linking, Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { theme } from "@/src/theme";
import { formatSalary, jobContactActions, type JobAction } from "@/src/utils/jobContact";

export type JobCountry = { code: string; name: string; flag: string; dial?: string };

export type JobCardData = {
  id: string;
  title: string;
  description: string;
  contact: string;
  contact_whatsapp?: boolean | null;
  country: string;
  salary: string | null;
};

const ICONS = { whatsapp: "logo-whatsapp", call: "call", email: "mail", link: "open-outline" } as const;

function openAction(action: JobAction) {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    // tel: and mailto: open the phone's own app without leaving a blank tab.
    if (action.key === "call" || action.key === "email") window.location.href = action.url;
    else window.open(action.url, "_blank", "noopener,noreferrer");
  } else {
    Linking.openURL(action.url).catch(() => {});
  }
}

/** The whole picture is shown, whatever its shape: never cropped. */
function JobImage({ uri, onPress, testID }: { uri: string; onPress?: () => void; testID?: string }) {
  const [ratio, setRatio] = useState(4 / 3);
  useEffect(() => {
    let active = true;
    Image.getSize(uri, (width, height) => { if (active && width && height) setRatio(width / height); }, () => {});
    return () => { active = false; };
  }, [uri]);
  return (
    <TouchableOpacity onPress={onPress} disabled={!onPress} activeOpacity={0.9} testID={testID}>
      <Image source={{ uri }} style={[styles.image, { aspectRatio: ratio }]} resizeMode="contain" />
    </TouchableOpacity>
  );
}

function Info({ icon, label, value, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string; testID: string }) {
  return (
    <View style={styles.info} testID={testID}>
      <View style={styles.infoIcon}><Ionicons name={icon} size={18} color={theme.colors.primary} /></View>
      <View style={{ flex: 1 }}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={styles.infoValue}>{value}</Text>
      </View>
    </View>
  );
}

export function JobCard({ job, countries, imageUri, onImagePress }: {
  job: JobCardData; countries: JobCountry[]; imageUri?: string; onImagePress?: () => void;
}) {
  const country = countries.find((item) => item.code === job.country);
  const actions = jobContactActions(job.contact, job.contact_whatsapp, country?.dial || "", job.country);
  return (
    <View style={styles.card} testID={`job-card-${job.id}`}>
      {imageUri ? <JobImage uri={imageUri} onPress={onImagePress} testID={`job-image-${job.id}`} /> : null}
      <View style={styles.body}>
        <Text style={styles.title} testID={`job-title-${job.id}`}>{job.title}</Text>
        <View style={styles.infos}>
          <Info icon="location" label="Localisation" testID={`job-location-${job.id}`}
            value={country ? `${country.flag} ${country.name}` : job.country} />
          {job.salary?.trim() ? (
            <Info icon="cash" label="Salaire" testID={`job-salary-${job.id}`} value={formatSalary(job.salary, job.country)} />
          ) : null}
        </View>

        <Text style={styles.section}>Description du poste</Text>
        {/* Always shown in full. */}
        <Text style={styles.desc} testID={`job-desc-${job.id}`} selectable>{job.description}</Text>

        <View style={styles.contactBox}>
          <Text style={styles.section}>Contact du recruteur</Text>
          <Text style={styles.contactValue} selectable testID={`job-contact-value-${job.id}`}>{job.contact}</Text>
          {actions.map((action) => (
            <TouchableOpacity
              key={action.key}
              style={[styles.button, action.key === "whatsapp" && styles.whatsapp]}
              onPress={() => openAction(action)}
              testID={`job-contact-${action.key}-${job.id}`}
            >
              <Ionicons name={ICONS[action.key]} size={18} color="#fff" />
              <Text style={styles.buttonText}>{action.label}</Text>
            </TouchableOpacity>
          ))}
          <Text style={styles.disclaim}>
            SPILOVEURE ne participe pas au recrutement — vous contactez directement l'employeur.
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, marginBottom: 14, overflow: "hidden", borderWidth: 1, borderColor: theme.colors.border, ...theme.shadow.card },
  image: { width: "100%", backgroundColor: "#F1F5F9" },
  body: { padding: 16, gap: 10 },
  title: { fontSize: 20, fontWeight: "900", color: theme.colors.textPrimary },
  infos: { gap: 8 },
  info: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#F8FAFC", borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, padding: 10 },
  infoIcon: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "#EEF2FF" },
  infoLabel: { fontSize: 11, fontWeight: "700", color: theme.colors.textSecondary },
  infoValue: { fontSize: 15, fontWeight: "900", color: theme.colors.textPrimary },
  section: { fontSize: 12, fontWeight: "800", color: theme.colors.textSecondary },
  desc: { fontSize: 14, lineHeight: 21, color: theme.colors.textPrimary },
  contactBox: { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 12, gap: 8 },
  contactValue: { fontSize: 15, fontWeight: "800", color: theme.colors.textPrimary },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: theme.colors.primary, paddingVertical: 13, borderRadius: 12 },
  whatsapp: { backgroundColor: "#128C7E" },
  buttonText: { color: "#fff", fontWeight: "900", fontSize: 14 },
  disclaim: { fontSize: 10, color: theme.colors.textSecondary, fontStyle: "italic" },
});
