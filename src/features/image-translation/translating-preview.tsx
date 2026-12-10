import { Image, reduceMotion, Shader, shadersAvailable, Text, token, View } from "nsh";
import { motion } from "../../components/motion";
import { Progress } from "../../components/ui/progress";

const IMAGE_TRANSLATING_SHIMMER = /* wgsl */ `
struct Uniforms {
  base: vec4f,
  sheen: vec4f,
  speed: f32,
}

fn shade(uv: vec2f) -> vec4f {
  let aspect = max(nsh.size.x, 1.0) / max(nsh.size.y, 1.0);
  let diag = (uv.x * aspect + uv.y * 0.55) / (aspect + 0.55);
  let phase = fract(nsh.time * uniforms.speed) * 1.9 - 0.45;
  let dist = diag - phase;
  let band = exp(-(dist * dist) / 0.032);
  let tint = mix(uniforms.base.rgb, uniforms.sheen.rgb, 0.24);
  let color = mix(uniforms.base.rgb, tint, band);
  let alpha = 0.62 + 0.14 * band;
  return vec4f(color, alpha);
}
`;

/** Right-pane live placeholder shown while an image translation run is in flight. */
export function TranslatingPreview(props: {
  sourceUrl: string;
  label: string;
  percent: number | null;
}) {
  return (
    <View class="relative h-64 w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-card">
      <Image
        src={props.sourceUrl}
        accessibilityElementsHidden={true}
        class="absolute inset-0 size-full object-contain opacity-20"
      />
      <If
        when={shadersAvailable()}
        else={
          <View accessibilityElementsHidden={true} class="absolute inset-0 bg-surface-subtle/60" />
        }
      >
        <Shader
          accessibilityElementsHidden={true}
          source={IMAGE_TRANSLATING_SHIMMER}
          paused={reduceMotion()}
          renderScale={0.5}
          uniforms={{
            base: token("surface-subtle"),
            sheen: token("brand"),
            speed: motion.shimmerSweep.speed,
          }}
          class="absolute inset-0"
        />
      </If>
      <View class="relative z-10 w-full max-w-xs gap-2.5 rounded-xl border border-border bg-card/90 px-4 py-3.5 shadow-control">
        <View class="w-full flex-row items-center justify-between gap-2">
          <Text class="text-xs font-medium text-foreground">{props.label}</Text>
          <If when={props.percent !== null}>
            <Text
              testID="image-progress-percent"
              class="text-xs font-medium text-muted-foreground tabular-nums"
            >
              {`${props.percent}%`}
            </Text>
          </If>
        </View>
        <Progress
          testID="image-progress"
          size="sm"
          value={props.percent ?? 0}
          indeterminate={props.percent === null}
          accessibilityLabel={props.label}
        />
      </View>
    </View>
  );
}
