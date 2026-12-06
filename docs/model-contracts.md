# Model Contracts

## Size Plan (8 GB RAM Compact Bundle)
| Model Id | Role | Precision | Files | Size (MB) | License |
|---|---|---|---|---|---|
| `sam2.1-tiny-video` | select+track | fp16 weights, fp32 I/O | 5 ONNX graphs | 79.3 | Apache-2.0 |
| `birefnet-lite` | matting | fp16 weights, fp32 I/O | 1 ONNX graph | 109.2 | MIT |
| **Total** | | | **6 ONNX files** | **188.5** | |

## Normalization
Both models expect CHW `float32` RGB in `[0, 1]` normalized with ImageNet mean/std:
- `mean = [0.485, 0.456, 0.406]`
- `std = [0.229, 0.224, 0.225]`

---

## `sam2.1-tiny-video` (`resources/models/sam2.1-tiny-video/`)
Source: `diffusionstudio/sam2.1-tiny-video-onnx-fp16` @ `66673b5db39371b7dd7847f4d3bc0d4f4179b79e`

### 1. `vision_encoder.onnx`
- **Inputs**:
  - `pixel_values`: `float32[1, 3, 512, 512]`
- **Outputs**:
  - `feats0`: `float32[1, 32, 128, 128]`
  - `feats1`: `float32[1, 64, 64, 64]`
  - `feats2`: `float32[1, 256, 32, 32]`
  - `feats2_no_mem`: `float32[1, 256, 32, 32]`
  - `vision_pos_embed`: `float32[1, 256, 32, 32]`

### 2. `mask_decoder.onnx`
- **Inputs**:
  - `feats0`: `float32[1, 32, 128, 128]`
  - `feats1`: `float32[1, 64, 64, 64]`
  - `feats2_cond`: `float32[1, 256, 32, 32]` (`feats2` on initial frame, or `conditioned_feats` from `memory_attention`)
  - `input_points`: `float32[1, 1, num_points, 2]` (x, y in 512×512 model coordinates)
  - `input_labels`: `int32[1, 1, num_points]` (`1` = foreground, `0` = background, `2` = box top-left, `3` = box bottom-right)
- **Outputs**:
  - `low_res_mask`: `float32[1, 1, 256, 256]` (logits)
  - `high_res_mask`: `float32[1, 1, 512, 512]` (logits)
  - `iou`: `float32[1, 1]`
  - `object_score_logits`: `float32[1, 1, 1]`
  - `object_pointer`: `float32[1, 1, 256]`

### 3. `memory_encoder.onnx`
- **Inputs**:
  - `feats2`: `float32[1, 256, 32, 32]`
  - `high_res_mask`: `float32[1, 1, 512, 512]`
  - `object_score_logits`: `float32[1, 1]` (squeeze last dim from decoder `object_score_logits`)
  - `binarize`: `float32[]` (scalar `1.0` for prompted frames, `0.0` for tracked)
- **Outputs**:
  - `memory_tokens`: `float32[1024, 1, 64]`
  - `memory_pos`: `float32[1024, 1, 64]`

### 4. `memory_attention.onnx`
- **Memory-bank geometry**: `7232 = 7 * 1024 + 16 * 4` tokens (`64`-dim each): up to 7 spatial memory frames (1024 tokens each) + up to 16 object pointers (each `1×256` pointer split into 4 × 64-dim tokens). Unused slots zero-padded.
- **Inputs**:
  - `current_vision_features`: `float32[1024, 1, 256]` (transposed/flattened `feats2_no_mem` or `feats2` `[256, 32, 32]` → `[1024, 1, 256]`)
  - `current_vision_position_embeddings`: `float32[1024, 1, 256]` (transposed/flattened `vision_pos_embed`)
  - `memory`: `float32[7232, 1, 64]`
  - `memory_pos`: `float32[7232, 1, 64]`
- **Outputs**:
  - `conditioned_feats`: `float32[1, 256, 32, 32]`

### 5. `pointer_tpos.onnx`
- **Inputs**:
  - `normalized_diffs`: `float32[16]` (frame distance / max distance)
- **Outputs**:
  - `pointer_pos`: `float32[16, 64]`

---

## `birefnet-lite` (`resources/models/birefnet-lite/`)
Source: `onnx-community/BiRefNet_lite-ONNX` @ `de15b22ba131738a16dff04aab8bdf8dc32e3ac1`

### `model_fp16.onnx`
- **Inputs**:
  - `input_image`: `float32[1, 3, 1024, 1024]`
- **Outputs**:
  - `output_image`: `float32[1, 1, 1024, 1024]` (logits; apply `1 / (1 + exp(-x))` for alpha `[0, 1]`)
