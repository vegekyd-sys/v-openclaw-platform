// Which makaron-cli `edit --image-model` id a request runs on.
// The provider used to run whatever model the CLI defaulted to and only reported "gpt-image-2";
// now the model is passed explicitly, and gpt-image-2 (still in older configs) means Flare.
export const DEFAULT_MODEL = "gpt-image-2.6-flare";

// Image models makaron-cli 0.17 accepts for single-image generate/edit. Midjourney (batch
// generation, not editing) and the NSFW route are left out on purpose.
export const MODELS = [
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
  "gemini",
  "gemini-2.1",
  "seedream-5.5",
  "z-image-turbo",
];

const ALIASES = { "gpt-image-2": DEFAULT_MODEL, flare: DEFAULT_MODEL };

/** The CLI model id for a requested model; unknown or empty means the default. */
export function cliModel(requested) {
  const id = String(requested ?? "").trim().replace(/^makaron(-image)?\//, "");
  const resolved = ALIASES[id] ?? id;
  return MODELS.includes(resolved) ? resolved : DEFAULT_MODEL;
}

/** makaron-cli arguments after the script path. */
export function editArgs({ model, inputImage, prompt }) {
  const args = ["edit", "--image-model", cliModel(model)];
  if (inputImage) args.push("--image", inputImage);
  args.push(String(prompt ?? "").trim() || "Edit this image naturally.");
  return args;
}
