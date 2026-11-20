"""DeepFilterNet entry point, run using the separate audio environment."""

import sys

from df.enhance import enhance, init_df, load_audio, save_audio

source, destination, model_dir = sys.argv[1:]
model, state, _ = init_df(model_dir, log_file=None, config_allow_defaults=True)
wave, _ = load_audio(source, sr=state.sr())
clean = enhance(model, state, wave, pad=True)
save_audio(destination, clean.clamp(-1, 32767 / 32768), sr=state.sr())
