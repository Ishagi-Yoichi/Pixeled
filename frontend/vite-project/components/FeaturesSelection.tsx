import { motion } from "framer-motion";
import { Focus, CheckCircle, Files } from "lucide-react";
import React from "react";

const features = [
  {
    icon: Files,
    title: "Local video tools",
    description: "Trim clips, convert to WebM, extract frames, or save the audio track.",
  },
  {
    icon: Focus,
    title: "Image Studio",
    description: "Edit curves, mix color, crop precisely, and compose layered images with live previews.",
  },
  {
    icon: CheckCircle,
    title: "Local image export",
    description: "Export PNG, JPEG, WebP, AVIF, or ICO and apply the same recipe to a batch.",
  },
];

const FeaturesSection = () => {
  return (
    <section id="features" className="relative z-20 py-32 px-6">
      <div className="container mx-auto grid gap-6 md:grid-cols-3 max-w-5xl">
        {features.map((f, i) => (
          <motion.div
            key={f.title}
            initial={{ opacity: 0, y: 30, filter: "blur(8px)" }}
            whileInView={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{
              duration: 0.7,
              delay: i * 0.12,
              ease: [0.22, 1, 0.36, 1],
            }}
            viewport={{ once: true }}
            className="rounded-2xl p-8 backdrop-blur-xl border"
            style={{
              background: "rgba(255,255,255,0.05)",
              borderColor: "rgba(255,255,255,0.08)",
            }}
          >
            <f.icon className="w-7 h-7 text-gold-soft mb-5" strokeWidth={1.5} />
            <h3 className="text-lg font-bold text-foreground mb-2">
              {f.title}
            </h3>
            <p
              className="text-sm leading-relaxed"
              style={{ color: "hsl(var(--text-muted))" }}
            >
              {f.description}
            </p>
          </motion.div>
        ))}
      </div>
    </section>
  );
};

export default FeaturesSection;
