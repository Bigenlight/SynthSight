import { motion } from 'motion/react';
import { SectionHeading } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import { CompareView } from './CompareView';

export function ScoreV2Section() {
  return (
    <section id="compare" className="relative min-h-screen w-full px-6 py-24 sm:py-32">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-14">
        <motion.div
          initial={{ opacity: 0, y: 32 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: DUR.section, ease: EASES.outExpo }}
        >
          <SectionHeading
            eyebrow="SSIM · LPIPS · CLIP · CHAMFER"
            title="How faithful is the copy?"
            description="Give it a photo and a drawing of the same subject. Four independent similarity axes measure what matches — structure, perception, semantics, silhouette."
          />
        </motion.div>

        <CompareView />
      </div>
    </section>
  );
}
