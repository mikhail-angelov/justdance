"""Remove overlays in normalized MOVE videos. Coordinates use a 306 x 172 reference frame."""
from pathlib import Path

import cv2 as cv
import numpy as np
import onnxruntime as ort

# Each layout lists rectangles (left, top, right, bottom). Include animated
# scoring halos, the lyrics, and the full path of the incoming pictograms.
LYRICS = (3, 146, 132, 172)
METER = (0, 27, 35, 159)
PROMPTS = (183, 118, 306, 169)
TOP = (113, 0, 195, 38)
LEFT = (12, 0, 89, 46)
LAYOUTS = {
    'old-town-road': [(36, 0, 130, 39), (175, 0, 262, 39), METER, LYRICS, (188, 109, 306, 170)],
    'cheap-thrills': [(132, 0, 207, 39), (0, 40, 35, 155), LYRICS, PROMPTS],
    'bonbon': [(134, 0, 207, 42), (0, 37, 34, 157), (13, 144, 125, 172), PROMPTS],
    'where-have-you-been': [(103, 0, 202, 32), (82, 32, 225, 57), (0, 26, 35, 166), (169, 116, 306, 169)],
    'con-calma': [(135, 0, 214, 45), (0, 38, 31, 160), LYRICS, (190, 122, 306, 169)],
    '7-rings': [TOP, METER, LYRICS, (177, 126, 306, 169)],
    'kill-this-love': [(69, 0, 242, 40), METER, LYRICS, (177, 128, 306, 169)],
    'jerk-it-out': [(37, 0, 92, 146), (28, 143, 143, 163), (184, 116, 306, 171)],
    'taki-taki': [(0, 131, 43, 172), (177, 126, 306, 171)],
    'havana': [TOP, METER, LYRICS, PROMPTS],
    'mi-mi-mi': [METER, LYRICS, PROMPTS],
    'temperature': [(83, 0, 159, 41), METER, LYRICS, (173, 125, 306, 169)],
    'toxic': [(114, 0, 192, 46), METER, LYRICS, PROMPTS],
    'pump-it': [(8, 0, 91, 40), (18, 61, 93, 120), (0, 129, 130, 162), PROMPTS],
    'lyubimka': [TOP, (0, 34, 29, 152), LYRICS, (182, 111, 306, 169)],
    'yunost': [(0, 150, 86, 172)],
    'utrennyaya-zaryadka': [(0, 36, 27, 149), (0, 0, 306, 25), (0, 24, 39, 43), (0, 150, 117, 172), (183, 115, 306, 172)],
    'baby-one-more-time': [(86, 0, 151, 40), (0, 41, 32, 158), LYRICS, (173, 125, 306, 169)],
    'what-is-love': [(126, 0, 201, 43), (0, 38, 30, 157), (19, 151, 113, 169), (187, 140, 306, 168)],
    'tainted-love': [(9, 0, 81, 45), METER, LYRICS, (183, 130, 306, 169)],
    'dragostea-din-tei': [TOP, METER, LYRICS, (171, 113, 306, 169)],
    'gimme-gimme-gimme': [(54, 0, 108, 39), METER, LYRICS, PROMPTS],
    'feel-good-inc': [(48, 0, 132, 44), (0, 30, 34, 157), LYRICS, PROMPTS],
    'good-feeling': [(47, 0, 114, 39), (0, 29, 34, 157), LYRICS, PROMPTS],
    'super-trouper': [(82, 0, 162, 46), (0, 35, 38, 162), LYRICS, PROMPTS],
    'dark-horse': [TOP, (0, 36, 34, 158), LYRICS, (167, 127, 306, 169)],
    'pchelovod': [(132, 0, 215, 39), (0, 39, 34, 157), (0, 146, 104, 172), PROMPTS],
    'turn-down-for-what': [TOP, METER, LYRICS, (188, 120, 306, 169)],
    'solnyshko-v-rukah': [(77, 0, 233, 49), (0, 36, 34, 160), LYRICS, PROMPTS],
    'hot-n-cold': [(5, 0, 89, 39), (19, 61, 87, 119), (0, 131, 134, 161), PROMPTS],
}


def load_model():
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    model = Path(__file__).resolve().parents[1] / 'local/batch/yolo11n-seg.onnx'
    return ort.InferenceSession(str(model), options, providers=['CPUExecutionProvider'])


def dancers(net, bgr):
    # YOLO11 segmentation prototypes at 1/4 input resolution. A minimum
    # height excludes the miniature coaches along the bottom of the screen.
    x = cv.dnn.blobFromImage(bgr, 1/255, (384, 224), swapRB=True)
    preds, protos = net.run(None, {'images': x})
    boxes = preds[0].T
    boxes = boxes[(boxes[:, 4] > .16) & (boxes[:, 3] > 67) & (boxes[:, 1] < 156)]
    mask = np.zeros((56, 96), 'f')
    for box in boxes[boxes[:, 4].argsort()[::-1][:24]]:
        cx, cy, w, h = box[:4] / 4
        ys = slice(max(0, int(cy-h/2)), int(cy+h/2+1))
        xs = slice(max(0, int(cx-w/2)), int(cx+w/2+1))
        logits = (box[-32:] @ protos[0].reshape(32, -1)).reshape(56, 96)
        mask[ys, xs] = np.maximum(mask[ys, xs], logits[ys, xs] + 1)
    return cv.resize(np.clip(mask, 0, 1), (306, 172))


def protect(name, people):
    # These layouts put text over close-ups, or have a stationary coach
    # well clear of the score strip. The HUD here takes precedence.
    if name in ('what-is-love', 'jerk-it-out', 'toxic', 'dark-horse', 'gimme-gimme-gimme',
                'feel-good-inc', 'good-feeling', 'super-trouper', 'hot-n-cold', 'pump-it'):
        people[:, :46] = 0
        people[:, 207:] = 0
    if name == 'what-is-love':
        people[130:] = 0
    if name == 'where-have-you-been':
        people[:51] = 0
    if name in ('utrennyaya-zaryadka', 'yunost', 'pchelovod'):
        people[149:, :112] = 0
    if name == 'temperature':
        people[151:] = 0
    if name in ('lyubimka', 'dragostea-din-tei'):
        people[:26] = 0
    if name in ('havana', 'bonbon', 'cheap-thrills'):
        people[115:, 239:] = 0
    if name == 'con-calma':
        people[82:136, 171:210] = 1
    if name in ('dark-horse', 'where-have-you-been', 'taki-taki'):
        people[144:, 165:] = 0
    if name in ('bonbon', 'toxic', 'super-trouper', 'con-calma', 'where-have-you-been',
                'pchelovod', 'tainted-love', 'utrennyaya-zaryadka', 'temperature', 'kill-this-love'):
        people[:30] = 0
    if name in ('super-trouper', 'bonbon', 'toxic'):
        people[:36, 112:191] = 0
    if name in ('tainted-love', 'utrennyaya-zaryadka'):
        people[28:153, :30] = 0
    if name == 'tainted-love':
        people[:50, :91] = 0
        people[148:, :118] = 0
    if name == 'where-have-you-been':
        people[:, :34] = 0
    if name in ('temperature', 'kill-this-love', 'tainted-love', 'taki-taki', 'lyubimka',
                'utrennyaya-zaryadka', 'con-calma'):
        people[108:136, 174:260] = np.maximum(people[108:136, 174:260], .87)
        people[151:, 176:] = 0
    if name == 'taki-taki':
        # The line of pictograms starts just below the platform.
        people[114:126, 166:] *= np.linspace(1, 0, 12, dtype='f')[:, None]
        people[126:, 166:] = 0
    if name == 'what-is-love':
        people[46:137, 34:] = 1
    if name == 'pchelovod':
        people[97:146, 80:222] = 1
    return people


def layout(name):
    mask = np.zeros((172, 306), 'f')
    for x, y, right, bottom in LAYOUTS[name]:
        mask[y:bottom, x:right] = 1
    # Feather outwards, so that no text at the inner edge bleeds through.
    dist = cv.distanceTransform((1-mask).astype('uint8'), cv.DIST_L2, 5)
    u = np.clip(1-dist/14, 0, 1)
    return u*u*(3-2*u)


def restore(small, zones, people):
    # Fill from the current frame at progressively larger distances.
    # Exclude both the overlays and the dancers from the sampled colours.
    guard = cv.dilate(people, np.ones((4, 4), 'uint8'))
    alpha = zones * (1 - cv.GaussianBlur(guard, (7, 7), 1.4))
    weight = ((zones < .1) & (guard < .2)).astype('f')
    samples = cv.merge([*cv.split(small.astype('f') * weight[:, :, None]), weight])
    levels = [cv.pyrDown(samples)]
    for _ in range(5):
        levels.append(cv.pyrDown(levels[-1]))
    colour = levels[-1][:, :, :3] / np.maximum(levels[-1][:, :, 3:], .0001)
    for level in reversed(levels):
        colour = cv.resize(colour, level.shape[1::-1])
        w = level[:, :, 3:]
        colour = (level[:, :, :3] + colour * .06) / (w + .06)
    return np.clip(colour, 0, 255).astype('uint8'), alpha


def composite(frame, fill, alpha):
    size = frame.shape[1::-1]
    a = cv.resize(alpha, size)
    return cv.blendLinear(frame, cv.resize(fill, size), 1-a, a)
