#include "xtrans.h"

#include <stdexcept>

#include "image.h"

namespace flux {
namespace {

constexpr int kBlock = 120;                // finished pixels of a tile, a multiple of 6
constexpr int kEdge = 12;                  // context around them, a multiple of 6
constexpr int kTile = kBlock + 2 * kEdge;
constexpr int kReach = 6;                  // sensor values needed beyond a tile
constexpr int kRow = kTile;                // one row down in a tile

struct Tile {
  float rgb[4][kTile * kTile][3];
  float y[kTile * kTile], pb[kTile * kTile], pr[kTile * kTile];
  float change[4][kTile * kTile];
  std::uint8_t even[4][kTile * kTile];
  std::uint8_t score[4][kTile * kTile];
};

inline float square(float v) { return v * v; }
inline float limited(float v, float low, float high) { return v < low ? low : v > high ? high : v; }

}  // namespace

Xtrans::Xtrans(const std::function<int(int, int)>& colorAt) {
  int count[3] = {0, 0, 0};
  for (int r = 0; r < 6; r++)
    for (int c = 0; c < 6; c++) {
      color[r][c] = colorAt(r, c);
      if (color[r][c] < 0 || color[r][c] > 2) throw std::runtime_error("This camera is not supported.");
      count[color[r][c]]++;
    }
  if (count[0] != 8 || count[1] != 20 || count[2] != 8) throw std::runtime_error("This camera is not supported.");
  static constexpr int orth[12] = {1, 0, 0, 1, -1, 0, 0, -1, 1, 0, 0, 1};
  static constexpr int patt[2][16] = {{0, 1, 0, -1, 2, 0, -1, 0, 1, 1, 1, -1, 0, 0, 0, 0}, {0, 1, 0, -2, 1, 0, -2, 0, 1, 1, -2, -2, 1, -1, -1, 1}};
  int found = 0;
  for (int row = 0; row < 3; row++)
    for (int col = 0; col < 3; col++)
      for (int ng = 0, d = 0; d < 10; d += 2) {
        const int g = color[row][col] == 1;
        if (color[(row + orth[d] + 6) % 6][(col + orth[d + 2] + 6) % 6] == 1) ng = 0;
        else ng++;
        if (ng == 4) loneRow = row, loneColumn = col, found++;
        if (ng == g + 1)
          for (int c = 0; c < 8; c++) {
            hexDown[row][col][c ^ (g * 2 & d)] = orth[d] * patt[g][c * 2] + orth[d + 1] * patt[g][c * 2 + 1];
            hexRight[row][col][c ^ (g * 2 & d)] = orth[d + 2] * patt[g][c * 2] + orth[d + 3] * patt[g][c * 2 + 1];
          }
      }
  if (!found) throw std::runtime_error("This camera is not supported.");
}

void Xtrans::demosaic(int width, int height, const std::function<void(int, int, int, float*)>& read, const std::function<void(int, int, int, const float*)>& write) const {
  if (width < 48 || height < 48) throw std::runtime_error("The RAW picture is too small.");
  constexpr int around = kEdge + kReach;  // rows and columns read beyond a row of tiles
  const int stride = width + 2 * around + kBlock;
  // Beyond the sensor the pattern goes on with the values six pixels in, or twelve and so on.
  const auto inside = [](int v, int size) {
    while (v < 0) v += 6;
    while (v >= size) v -= 6;
    return v;
  };
  int hexSensor[3][3][8], hexTile[3][3][8];
  for (int r = 0; r < 3; r++)
    for (int c = 0; c < 3; c++)
      for (int k = 0; k < 8; k++) {
        hexSensor[r][c][k] = hexDown[r][c][k] * stride + hexRight[r][c][k];
        hexTile[r][c][k] = hexDown[r][c][k] * kRow + hexRight[r][c][k];
      }

  parallelRows((height + kBlock - 1) / kBlock, [&](int first, int last) {
    auto tile = std::make_unique<Tile>();
    std::vector<float> sensor(static_cast<std::size_t>(stride) * (kTile + 2 * kReach));
    std::vector<float> finished(static_cast<std::size_t>(kBlock) * 3);
    for (int n = first; n < last; n++) {
      const int top = n * kBlock, rows = std::min(kBlock, height - top);
      for (int y = 0; y < kTile + 2 * kReach; y++) {
        float* line = sensor.data() + static_cast<std::size_t>(y) * stride;
        read(inside(top - around + y, height), 0, width, line + around);
        for (int x = 0; x < around; x++) line[x] = line[around + inside(x - around, width)];
        for (int x = around + width; x < stride; x++) line[x] = line[around + inside(x - around, width)];
      }
      for (int left = 0; left < width; left += kBlock) {
        const int columns = std::min(kBlock, width - left);
        auto& rgb = tile->rgb;
        // Tile (0,0) is sensor (top - kEdge, left - kEdge); kEdge is a multiple of 6, so patterns line up.
        const auto kind = [&](int r, int c) { return color[(top + r) % 6][(left + c) % 6]; };
        const auto place = [&](int r, int c) { return sensor.data() + static_cast<std::size_t>(r + kReach) * stride + left + c + kReach; };
        const int loneR = ((loneRow - top) % 3 + 3) % 3, loneC = ((loneColumn - left) % 3 + 3) % 3;

        // Green in four directions: along rows, along columns, both diagonals.
        for (int r = 0; r < kTile; r++) {
          const int swap = (r - loneR + 3) % 3 == 0;
          for (int c = 0; c < kTile; c++) {
            const float* s = place(r, c);
            const int f = kind(r, c), at = r * kRow + c;
            if (f == 1) {
              for (auto& d : rgb) d[at][0] = 0, d[at][1] = s[0], d[at][2] = 0;
              continue;
            }
            const int* hex = hexSensor[(top + r) % 3][(left + c) % 3];
            float low = s[hex[0]], high = low;
            for (int k = 1; k < 6; k++) low = std::min(low, s[hex[k]]), high = std::max(high, s[hex[k]]);
            const float green[4] = {
                (174 * (s[hex[1]] + s[hex[0]]) - 46 * (s[2 * hex[1]] + s[2 * hex[0]])) / 256,
                (223 * s[hex[3]] + 33 * s[hex[2]] + 92 * (s[0] - s[-hex[2]])) / 256,
                (164 * s[hex[4]] + 92 * s[-2 * hex[4]] + 33 * (2 * s[0] - s[3 * hex[4]] - s[-3 * hex[4]])) / 256,
                (164 * s[hex[5]] + 92 * s[-2 * hex[5]] + 33 * (2 * s[0] - s[3 * hex[5]] - s[-3 * hex[5]])) / 256,
            };
            for (int d = 0; d < 4; d++) {
              float* p = rgb[d ^ swap][at];
              p[f] = s[0];
              p[2 - f] = 0;
              p[1] = limited(green[d], low, high);
            }
          }
        }

        // Red and blue at the lone greens.
        for (int r = loneR + 3; r < kTile - 2; r += 3)
          for (int c = loneC + 3; c < kTile - 2; c += 3) {
            const int at = r * kRow + c;
            int h = kind(r, c + 1);
            float both[3][6] = {}, off[6] = {};
            int out = 0;
            for (int i = 1, d = 0; d < 6; d++, i ^= kRow ^ 1, h ^= 2) {
              const auto* p = rgb[out] + at;
              for (int k = 0; k < 2; k++, h ^= 2) {
                const float *a = p[i << k], *b = p[-(i << k)];
                const float g = 2 * p[0][1] - a[1] - b[1];
                both[h][d] = g + a[h] + b[h];
                if (d > 1) off[d] += square(a[1] - b[1] - a[h] + b[h]) + square(g);
              }
              if (d > 1 && (d & 1) && off[d - 1] < off[d]) both[0][d] = both[0][d - 1], both[2][d] = both[2][d - 1];
              if (d < 2 || (d & 1)) {
                rgb[out][at][0] = std::max(0.0f, both[0][d] / 2);
                rgb[out][at][2] = std::max(0.0f, both[2][d] / 2);
                out++;
              }
            }
          }

        // Red at blue pixels and the other way round.
        for (int r = 3; r < kTile - 3; r++) {
          const int along = (r - loneR + 3) % 3 ? kRow : 1, across = 3 * (along ^ kRow ^ 1);
          for (int c = 3; c < kTile - 3; c++) {
            const int f = 2 - kind(r, c), at = r * kRow + c;
            if (f == 1) continue;
            for (int d = 0; d < 4; d++) {
              auto* p = rgb[d] + at;
              const bool near = d > 1 || ((d ^ along) & 1) ||
                                std::fabs(p[0][1] - p[along][1]) + std::fabs(p[0][1] - p[-along][1]) < 2 * (std::fabs(p[0][1] - p[across][1]) + std::fabs(p[0][1] - p[-across][1]));
              const int i = near ? along : across;
              p[0][f] = std::max(0.0f, (p[i][f] + p[-i][f] + 2 * p[0][1] - p[i][1] - p[-i][1]) / 2);
            }
          }
        }

        // Red and blue in the 2x2 blocks of green.
        for (int r = 2; r < kTile - 2; r++) {
          if ((r - loneR + 3) % 3 == 0) continue;
          for (int c = 2; c < kTile - 2; c++) {
            if ((c - loneC + 3) % 3 == 0) continue;
            const int at = r * kRow + c;
            const int* hex = hexTile[(top + r) % 3][(left + c) % 3];
            for (int d = 0; d < 4; d++) {
              auto* p = rgb[d] + at;
              const float *a = p[hex[d * 2]], *b = p[hex[d * 2 + 1]];
              if (hex[d * 2] + hex[d * 2 + 1]) {
                const float g = 3 * p[0][1] - 2 * a[1] - b[1];
                p[0][0] = std::max(0.0f, (g + 2 * a[0] + b[0]) / 3);
                p[0][2] = std::max(0.0f, (g + 2 * a[2] + b[2]) / 3);
              } else {
                const float g = 2 * p[0][1] - a[1] - b[1];
                p[0][0] = std::max(0.0f, (g + a[0] + b[0]) / 2);
                p[0][2] = std::max(0.0f, (g + a[2] + b[2]) / 2);
              }
            }
          }
        }

        // How much brightness and colour bend along each direction.
        static constexpr int step[4] = {1, kRow, kRow + 1, kRow - 1};
        for (int d = 0; d < 4; d++) {
          float *y = tile->y, *pb = tile->pb, *pr = tile->pr, *change = tile->change[d];
          const auto* p = rgb[d];
          for (int i = 0; i < kTile * kTile; i++) {
            y[i] = 0.2627f * p[i][0] + 0.6780f * p[i][1] + 0.0593f * p[i][2];
            pb[i] = (p[i][2] - y[i]) * 0.56433f;
            pr[i] = (p[i][0] - y[i]) * 0.67815f;
          }
          const int f = step[d];
          for (int r = 4; r < kTile - 4; r++)
            for (int i = r * kRow + 4; i < r * kRow + kTile - 4; i++)
              change[i] = square(2 * y[i] - y[i + f] - y[i - f]) + square(2 * pb[i] - pb[i + f] - pb[i - f]) + square(2 * pr[i] - pr[i + f] - pr[i - f]);
        }

        // A direction scores with every pixel nearby where it bends little.
        for (int r = 6; r < kTile - 6; r++) {
          float limit[kTile];
          for (int c = 6; c < kTile - 6; c++) {
            const int i = r * kRow + c;
            limit[c] = 8 * std::min(std::min(tile->change[0][i], tile->change[1][i]), std::min(tile->change[2][i], tile->change[3][i]));
          }
          for (int d = 0; d < 4; d++) {
            std::uint8_t* even = tile->even[d] + r * kRow;
            for (int c = 6; c < kTile - 6; c++) even[c] = 0;
            for (int v = -1; v <= 1; v++)
              for (int h = -1; h <= 1; h++) {
                const float* change = tile->change[d] + (r + v) * kRow + h;
                for (int c = 6; c < kTile - 6; c++) even[c] = static_cast<std::uint8_t>(even[c] + (change[c] <= limit[c]));
              }
          }
        }
        for (int d = 0; d < 4; d++)
          for (int r = kEdge; r < kEdge + rows; r++) {
            std::uint8_t column[kTile] = {};
            for (int v = -2; v <= 2; v++) {
              const std::uint8_t* even = tile->even[d] + (r + v) * kRow;
              for (int c = kEdge - 2; c < kTile - kEdge + 2; c++) column[c] = static_cast<std::uint8_t>(column[c] + even[c]);
            }
            std::uint8_t* score = tile->score[d] + r * kRow;
            for (int c = kEdge; c < kTile - kEdge; c++) score[c] = static_cast<std::uint8_t>(column[c - 2] + column[c - 1] + column[c] + column[c + 1] + column[c + 2]);
          }

        // The average of the directions that score best.
        for (int r = kEdge; r < kEdge + rows; r++) {
          for (int c = 0; c < columns; c++) {
            const int i = r * kRow + c + kEdge;
            const int s[4] = {tile->score[0][i], tile->score[1][i], tile->score[2][i], tile->score[3][i]};
            int most = std::max(std::max(s[0], s[1]), std::max(s[2], s[3]));
            most -= most >> 3;
            float sum[3] = {0, 0, 0}, count = 0;
            for (int d = 0; d < 4; d++) {
              const float use = s[d] >= most ? 1.0f : 0.0f;
              for (int k = 0; k < 3; k++) sum[k] += use * rgb[d][i][k];
              count += use;
            }
            for (int k = 0; k < 3; k++) finished[static_cast<std::size_t>(c) * 3 + k] = sum[k] / count;
          }
          write(top + r - kEdge, left, columns, finished.data());
        }
      }
    }
  });
}

}  // namespace flux
