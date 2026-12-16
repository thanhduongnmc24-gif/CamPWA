# DriveCam NEC — Bản PWA (GitHub Pages) + Phân Quyền Tài Khoản Camera

Phiên bản Web PWA chuyển đổi hoàn chỉnh từ ứng dụng gốc `DriveCam` (iOS SwiftUI), hỗ trợ cài đặt ra màn hình chính **iPhone / iPad / Android / PC**, đăng nhập theo tài khoản và phân chia rõ **tài khoản nào được xem trực tiếp / xem lại camera nào**.

## 1. Đưa lên GitHub Pages (Tự động 100%)

1. Giải nén bộ mã nguồn này và đẩy (`git push`) toàn bộ lên repository GitHub của bạn (nhánh `main` hoặc `master`).
2. Trên GitHub, mở **Settings → Pages → Build and deployment**:
   - Tại mục **Source**, chọn **GitHub Actions**.
3. Workflow `.github/workflows/deploy-pages.yml` sẽ tự động chạy và xuất bản ứng dụng PWA tại:
   `https://<ten-github-cua-ban>.github.io/<ten-repo>/`
4. Mở đường dẫn trên bằng **Safari (iPhone)** → bấm **Chia sẻ → Thêm vào MH chính** (hoặc **Chrome trên Android → Cài đặt ứng dụng**).

## 2. Tài khoản mặc định để đăng nhập ngay

- **Quản trị viên (`admin` / `admin123`)**: Xem toàn bộ 9 khung NEC + 7 thư mục Google Drive, mở tab **Phân quyền** để thêm/xóa tài khoản, đổi mật khẩu, tích chọn từng camera cho từng người và cấu hình kết nối.
- **Gia đình (`giadinh` / `giadinh123`)**: Chỉ xem 6 khung sinh hoạt chung (ẩn `Chuồng Bò` và `Dahua Bếp`).
- **Nhân viên (`nhanvien` / `nhanvien123`)**: Chỉ xem trực tiếp 3 khung ngoài sân (`Chuồng Bò`, `Imou Sân`, `Sân Sau 1`), tự động khóa tab Xem lại và khóa tải MP4.

*(Sau khi đăng nhập `admin`, hãy đổi mật khẩu `admin` và tắt tùy chọn "Hiện nút chọn nhanh tài khoản mẫu ở màn hình Đăng nhập" trong tab Phân quyền).*

## 3. Hai chế độ kết nối Camera thực tế

### Cách A — Nhanh nhất (Chỉ dùng GitHub Pages)
Đăng nhập `admin` → vào tab **Phân quyền**:
- Ở mục **Trực tiếp**, chuyển nguồn phát sang **Bảng NEC Live (4G/Wi-Fi)** (`https://camera.ha-duongnt.io.vn`).
- Dán **Link thư mục `Camera-NEC`** và **Google Drive API Key** rồi bấm **Lưu cấu hình kết nối**.

### Cách B — Bảo mật tuyệt đối phía Server (Khuyên dùng khi cấp tài khoản cho người ngoài)
Để người dùng biết kỹ thuật không thể bấm F12 xem link gốc hoặc API Key, hãy chạy 1 trong 2 Backend đi kèm rồi dán URL vào ô **1. Địa chỉ Backend API Gateway** trong tab Phân quyền (bấm **Đồng bộ phân quyền lên Gateway**):
- **Không cần máy chủ (Miễn phí 100% với Cloudflare Workers)**: Dùng thư mục `worker/` (`npx wrangler deploy`).
- **Chạy chung máy chủ Home Assistant (hỗ trợ luôn FFmpeg đổi `hev1` sang `hvc1` cho clip cũ)**: Dùng thư mục `backend-ha/` (`docker compose up -d`).
