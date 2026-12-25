-- Purpose lines for the 80 posts published between 20261224100000 being written and the publish check
-- learning to write them (v0.1.20). Same rules as that file: a post that already has a line keeps it,
-- unknown posts are ignored, updated_at stays put.
alter table public.prompts disable trigger prompts_updated_at;

update public.prompts p
set purpose = jsonb_build_object('en', v.en, 'vi', v.vi)
from (values
  ('bf58d9ba-304e-4456-9d49-20fc692a3482'::uuid, 'Make a slide image in 1970s pop art style with thick outlines', 'Tạo ảnh slide phong cách pop art thập niên 1970, viền đen đậm'),
  ('fa679904-5658-462f-9b52-41e456bce513'::uuid, 'Make a slide image with liquid chrome and Y2K acid colors', 'Tạo ảnh slide kiểu Y2K với kim loại lỏng và màu ánh kim'),
  ('0008d609-1199-4b9f-8711-5db215c8fe93'::uuid, 'Make a light pop slide image with tilted pastel blocks', 'Tạo ảnh slide tối giản với các khối màu pastel đặt nghiêng'),
  ('b1171cc9-791d-4351-a0c9-ca69a48663ef'::uuid, 'Make a Swiss style slide image with bold diagonal blocks', 'Tạo ảnh slide kiểu Thụy Sĩ với khối màu mạnh và bố cục chéo'),
  ('84438284-7da2-422d-8f97-e100dac8ce52'::uuid, 'Make a dark slide image that looks like a newspaper feature', 'Tạo ảnh slide nền đen trông như một trang báo chuyên đề'),
  ('7a978dec-e4ed-4c76-9e19-d3ef9565ac77'::uuid, 'Make a pixel art slide image with a 1990s computer', 'Tạo ảnh slide pixel art với máy tính màn hình lồi thập niên 1990'),
  ('65a612e0-6eb1-48dc-b4ce-3c0dd6665612'::uuid, 'Make a slide image that looks like a handmade paper collage', 'Tạo ảnh slide giống trang sổ cắt dán giấy thủ công'),
  ('855bc5a5-c63c-4143-b243-a08c2e3214d8'::uuid, 'Make a dark slide image with glass panels and aurora light', 'Tạo ảnh slide nền tối với tấm kính mờ và ánh cực quang'),
  ('608789e1-fa99-4638-b337-5306f9f74d3a'::uuid, 'Make a glossy 2000s style slide image with sky and grass', 'Tạo ảnh slide bóng bẩy kiểu những năm 2000 với trời xanh, cỏ xanh'),
  ('bdcbb1b1-c4a3-45fa-bc2d-a3849169de35'::uuid, 'Make a slide image with chunky cards that look like soft clay', 'Tạo ảnh slide với các thẻ 3D dày, tròn như nặn từ đất sét'),
  ('915422f8-6d32-4149-99d9-c9c0d4bd4d3d'::uuid, 'Make a slide image with realistic leather, brass and wood', 'Tạo ảnh slide giả chất liệu thật như da, đồng và gỗ'),
  ('3ada39c0-03a2-4c33-b9dd-1316d4ed4db6'::uuid, 'Make a geography lesson deck where one scene comes alive step by step', 'Làm slide Địa lí, một khung cảnh sống dậy dần qua từng giai đoạn'),
  ('81c2c76b-6ec2-400b-8b47-6b9dca9eb0ed'::uuid, 'Make a poetry lesson deck with notes in the margin, like a book page', 'Làm slide Ngữ văn đọc hiểu thơ, có ghi chú bên lề như trang sách'),
  ('b9346cbc-a520-4cb4-b906-f51aebbe2623'::uuid, 'Make a history lesson deck that tells a battle through rising tides', 'Làm slide Lịch sử kể một trận đánh theo mực nước lên xuống'),
  ('329b9939-9386-441a-b63f-ea1e430290cf'::uuid, 'Make a math lesson deck that proves a theorem with drawings', 'Làm slide Toán chứng minh định lí bằng hình vẽ'),
  ('5fb3aad5-6d14-490b-bb7a-cbaaf05e26bc'::uuid, 'Make a review game deck where students click a tile to get a question', 'Làm slide trò chơi ôn tập, bấm vào ô để mở câu hỏi'),
  ('87769c0a-ea22-497b-bfb1-6f0dec59e98a'::uuid, 'Make a quarterly report deck with real charts you can edit', 'Làm slide báo cáo quý với biểu đồ thật, sửa được số liệu'),
  ('eda04ac0-a853-4274-b102-cbebc75a1071'::uuid, 'Control an Eight Sleep bed: temperature, alarms and schedules', 'Điều khiển nệm Eight Sleep: nhiệt độ, báo thức và lịch'),
  ('890ef3fe-c99b-4ba6-b523-2564d958aeec'::uuid, 'Ask Gemini from the command line for answers, summaries or drafts', 'Gọi Gemini từ dòng lệnh để hỏi, tóm tắt hoặc soạn nội dung'),
  ('1367ebc3-f8b0-478b-a2de-12f39d522451'::uuid, 'Fix GitHub issues and open the pull requests in the background', 'Tự sửa issue trên GitHub rồi mở pull request, chạy ngầm'),
  ('5e2a26ef-cd0b-42a1-a55e-2e6eb66a054f'::uuid, 'Find GIFs, download them and pull out still frames', 'Tìm ảnh GIF, tải về và tách thành ảnh tĩnh'),
  ('23bc4b63-cb35-4be9-b18b-1161c9d19e6c'::uuid, 'Work with GitHub issues, pull requests and CI from the command line', 'Xử lý issue, pull request và CI trên GitHub bằng dòng lệnh'),
  ('bd24d464-8202-4133-8f3d-8c291a318c0a'::uuid, 'Turn raw notes into an article, one paragraph at a time', 'Biến ghi chép thô thành bài viết, làm từng đoạn một'),
  ('ec35bff6-33d7-4639-a85e-670f0e255aec'::uuid, 'Block dangerous git commands before Claude Code runs them', 'Chặn lệnh git nguy hiểm trước khi Claude Code chạy'),
  ('ffa5069e-94e7-4f4e-82f9-b554b460bb10'::uuid, 'Replace "as" type casts in test files with shoehorn', 'Thay các chỗ ép kiểu "as" trong file test bằng shoehorn'),
  ('340e7c98-180e-434b-8b28-5c4764e9f6f0'::uuid, 'Create the folders for a coding course: problems, answers, notes', 'Tạo sẵn thư mục bài tập lập trình: đề bài, lời giải, giải thích'),
  ('78333674-911a-4a7f-a5e4-4062b603e1ce'::uuid, 'Answer hard questions until your plan holds up', 'Hỏi vặn kế hoạch của bạn đến khi hết chỗ hở'),
  ('e7eff630-75a3-4301-aebb-882c62a71127'::uuid, 'Create images, videos and audio through fal.ai', 'Tạo ảnh, video và âm thanh qua fal.ai'),
  ('3c4af475-6cd7-4b6e-8f06-256809d4cacd'::uuid, 'Good ways to build fast React and Next.js interfaces', 'Cách viết giao diện React và Next.js gọn và chạy nhanh'),
  ('c81df30e-0441-4ce4-b523-bcae29374402'::uuid, 'Make animated web slides, from scratch or from a PowerPoint file', 'Làm slide web có hiệu ứng, từ đầu hoặc từ file PowerPoint'),
  ('345604c6-621a-4bd6-9d6b-fdceef07e106'::uuid, 'Write pitch decks, investor memos and financial models', 'Soạn pitch deck, bản tóm tắt và mô hình tài chính để gọi vốn'),
  ('ddaeeebf-d6af-4c28-a9a6-40bb406ed472'::uuid, 'Write cold emails, follow-ups and updates to investors', 'Viết email làm quen, nhắc lại và cập nhật cho nhà đầu tư'),
  ('df48eef9-a105-432a-a365-406a1bf3f531'::uuid, 'Old skill for building ChatGPT apps, replaced by mcp-app-builder', 'Skill cũ để làm ứng dụng ChatGPT, đã thay bằng mcp-app-builder'),
  ('941a2ef5-7c3b-4adf-a00e-5dfc28af284c'::uuid, 'Learn the right way to build MCP servers with mcp-use', 'Hướng dẫn làm MCP server bằng framework mcp-use'),
  ('964c6d86-430c-4ad8-a893-7370fbba833b'::uuid, 'Old skill for building MCP servers, replaced by mcp-app-builder', 'Skill cũ để làm MCP server, đã thay bằng mcp-app-builder'),
  ('be8fba7b-d1c7-4547-8303-572c4376d951'::uuid, 'Edit a raw screen recording into a clean demo video', 'Dựng video quay màn hình thô thành video demo gọn gàng'),
  ('a85b3d83-4f81-433d-9493-3bc719a55a40'::uuid, 'Plan a 3-step demo before you start recording', 'Lên kịch bản demo 3 bước trước khi quay màn hình'),
  ('24f5a561-4305-488f-adc4-e7303589f7ef'::uuid, 'Run a team of coding agents within a daily spending limit', 'Điều phối một nhóm agent viết code trong hạn mức chi mỗi ngày'),
  ('8c7f61f2-fce5-4a47-8857-42a76750f063'::uuid, 'Save where you are in your work so you can pick it up later', 'Lưu lại việc đang làm dở để lần sau làm tiếp'),
  ('a289f946-f116-43d4-9a98-4cec630fda7b'::uuid, 'Animate an interface in code, or turn a design into a video or GIF', 'Tạo chuyển động cho giao diện, hoặc xuất thiết kế ra video, GIF'),
  ('77313cb9-2b2f-42da-b927-8c9b5fc73869'::uuid, 'Read the colors, fonts and spacing of a website into a style guide', 'Đo màu, font, khoảng cách của một website rồi ghi thành DESIGN.md'),
  ('7c4ddbb7-159a-4997-a7b9-2fb73e53364c'::uuid, 'Find duplicated code that could be shared, without changing it', 'Tìm code bị lặp nên gom lại dùng chung, chỉ báo cáo'),
  ('c7806764-537e-44e0-b316-1626a2e0146e'::uuid, 'Turn a claim on your page into a small, clear chart', 'Biến một con số trên trang web thành biểu đồ nhỏ dễ hiểu'),
  ('9abbc057-b363-41c9-9799-702f882fbf84'::uuid, 'Draw a product or game world when your page has no artwork', 'Vẽ sản phẩm hoặc thế giới game khi trang web chưa có hình'),
  ('9975e66b-0ce4-4e26-9a9c-89cad79f2d2e'::uuid, 'Arrange your photos into a story, like a magazine spread', 'Sắp xếp ảnh có sẵn thành một câu chuyện như trang tạp chí'),
  ('19f549a2-f4dd-41dc-967f-4299c0fe9f8e'::uuid, 'Style guide for list-like pages: portfolios, catalogs, schedules', 'Phong cách cho trang dạng danh mục: portfolio, catalogue, lịch'),
  ('a5ae89fe-1cf6-406c-9b59-4db17a86b05d'::uuid, 'Draw a mascot for your website, in several poses', 'Vẽ linh vật SVG cho website với vài tư thế khác nhau'),
  ('7cd56d36-8d48-48ce-9860-10c8fe28204e'::uuid, 'Create and edit Excel files with working formulas and charts', 'Tạo và sửa file Excel có công thức và biểu đồ chạy được'),
  ('a2b5684c-ae70-4f32-ae76-13eb9d5f453b'::uuid, 'Study top mobile apps, then use what you learn to build yours', 'Nghiên cứu các app di động hàng đầu để làm app của bạn'),
  ('0aeec4c4-5214-4f4a-84c8-652055758235'::uuid, 'Map out an unfamiliar codebase before you change it', 'Vẽ bản đồ một codebase lạ trước khi bạn sửa code'),
  ('01753b51-7e98-40ae-8370-3fa1a184cce4'::uuid, 'Turn your past Codex chats into notes in Obsidian', 'Biến lịch sử chat Codex thành ghi chú trong Obsidian'),
  ('032efc7f-f462-4c26-8c40-8985d0e56e50'::uuid, 'Turn your past GitHub Copilot chats into notes in Obsidian', 'Biến lịch sử chat GitHub Copilot thành ghi chú trong Obsidian'),
  ('bbeb25c3-a3aa-420e-8a5a-cd899b935d3d'::uuid, 'Find and add missing links between your wiki pages', 'Tìm và thêm liên kết còn thiếu giữa các trang wiki'),
  ('df1afa5b-6de8-4c42-a6e6-c06e92b6d8a7'::uuid, 'Challenge the assumptions in your question and draw a mind map', 'Lật lại các giả định trong câu hỏi rồi vẽ thành sơ đồ tư duy'),
  ('97d47d26-b51a-44fa-90fe-a4d31afa6d1f'::uuid, 'Keep Claude''s prompt cache warm while you are away, to save cost', 'Giữ cache của Claude khi bạn tạm nghỉ để đỡ tốn tiền'),
  ('b059715a-3856-4683-880f-e842c0e11c41'::uuid, 'Make web slides from a topic or rough notes, then edit them', 'Làm slide web từ một chủ đề hoặc ghi chú thô, sửa lại được'),
  ('55a191ce-6b85-48d3-aa60-48ea2d88fd45'::uuid, 'Build and run robot workcells in ARMATURE Studio', 'Dựng và chạy cụm làm việc của robot trong ARMATURE Studio'),
  ('6f0b8674-4b31-438e-8682-0c9074b53924'::uuid, 'Get the captions of a YouTube video as text or a subtitle file', 'Lấy phụ đề của video YouTube dạng chữ hoặc file SRT, VTT'),
  ('ffbea569-d151-4357-8723-303eb324b05f'::uuid, 'Get YouTube subtitles for reading along or translating', 'Lấy phụ đề YouTube để đọc theo hoặc dịch'),
  ('6a9114b5-7537-4ef3-96dd-a337ef7a3235'::uuid, 'Get everything said in a YouTube video so you can quote or sum it up', 'Lấy toàn bộ lời nói trong video YouTube để trích dẫn, tóm tắt'),
  ('397e8527-83b0-48f6-b149-8d6b7b839c70'::uuid, 'Search YouTube and read videos, channels and playlists as text', 'Tìm trên YouTube và đọc video, kênh, playlist dưới dạng chữ'),
  ('e1727227-3865-4808-92a6-6214726b11b8'::uuid, 'Turn a video link into text you can read, sum up or translate', 'Chuyển link video thành chữ để đọc, tóm tắt hoặc dịch'),
  ('9881bf1c-7803-4d4c-87d6-a83a041cb1dc'::uuid, 'Make a calm reel: scenes change while the horizon stays still', 'Tạo reel êm như phim: cảnh đổi liên tục, đường chân trời đứng yên'),
  ('c7934d55-9ce6-4f15-80bd-c713a63cc6e1'::uuid, 'Make a reel where a 3D phone comes apart layer by layer', 'Tạo reel 3D tách chiếc điện thoại ra từng lớp, có chú thích'),
  ('3165b1e1-c8dd-4e8c-b1ec-8ecb98f02d62'::uuid, 'Make a black and white line art reel in the style of Dan Koe', 'Tạo reel nét vẽ trắng trên nền đen theo phong cách Dan Koe'),
  ('8ceb957a-0e4c-474a-874a-0095862fe693'::uuid, 'Make a reel where a line graph draws itself and a number counts up', 'Tạo reel đồ thị tự vẽ kèm con số tăng dần'),
  ('26573701-2df0-4965-8940-972ddaa39ab6'::uuid, 'Make a flat, colorful space reel in the style of Kurzgesagt', 'Tạo reel vũ trụ hình phẳng nhiều màu theo phong cách Kurzgesagt'),
  ('3b085151-c508-4f4b-909a-4dc9fdd5387e'::uuid, 'Pull the colors, fonts and spacing of a website into token files', 'Lấy màu, font, khoảng cách của một website thành file token'),
  ('dd5729e9-f2c6-4994-853c-c95ff13ef26a'::uuid, 'Sum up this chat so another agent can carry on the work', 'Tóm tắt cuộc trò chuyện để agent khác làm tiếp'),
  ('34226501-578c-4ee1-9331-cb5ce9a375d1'::uuid, 'Design admin and moderation tools for a Roblox game', 'Thiết kế công cụ quản trị và kiểm duyệt cho game Roblox'),
  ('8b4c3788-39e6-4bfb-ae68-6e4fde0112fa'::uuid, 'Plan what to track in a Roblox game: retention, sales, drop-off', 'Lên kế hoạch đo số liệu game Roblox: giữ chân, doanh thu, bỏ cuộc'),
  ('44fbea29-21f5-48dd-b502-106a7e7a4188'::uuid, 'Make a Roblox game feel better with sound, motion and effects', 'Làm game Roblox chơi đã hơn bằng âm thanh, chuyển động, hiệu ứng'),
  ('84882cfa-15c8-4dfd-aa1a-e0ef1a773aa1'::uuid, 'Find, make and organize models and images for a Roblox game', 'Tìm, tạo và sắp xếp mô hình, hình ảnh cho game Roblox'),
  ('89784a72-c095-4292-91e1-fcd86585e285'::uuid, 'Check the screens of an Android app on an emulator or phone', 'Kiểm tra giao diện app Android trên máy ảo hoặc điện thoại'),
  ('2f70d114-6a66-4908-93bc-dd221986be6a'::uuid, 'Run a full check of an AI agent: security, patterns and quality', 'Kiểm tra toàn diện một AI agent: bảo mật, cách chạy, chất lượng'),
  ('5e8b74f3-d881-4031-9662-1d410a7ff6cf'::uuid, 'Check an AI agent for endless loops, bad retries and tool misuse', 'Kiểm tra AI agent có bị lặp vô hạn hay thử lại quá nhiều không'),
  ('513b3088-5b48-4c3c-b620-c91829bdd846'::uuid, 'Check code for clear names, good structure and documentation', 'Kiểm tra code: đặt tên, cách tổ chức và tài liệu'),
  ('a696e108-cacc-4cad-8af4-fceb99263acf'::uuid, 'Check code for exposed secrets, unsafe input and risky packages', 'Tìm lỗ hổng trong code: lộ mật khẩu, dữ liệu vào, thư viện lỗi'),
  ('944097aa-d46a-4aeb-afcf-87defbd7fc71'::uuid, 'Rewrite your point in the voice of a famous person', 'Viết lại ý của bạn theo giọng văn của người nổi tiếng'),
  ('bee6acd9-c1ee-4155-a8ba-297147cb5cb8'::uuid, 'Plan and review video shots the way a film director would', 'Lên kế hoạch và góp ý từng cảnh quay như một đạo diễn')
) as v (id, en, vi)
where p.id = v.id and p.purpose = '{}'::jsonb;

alter table public.prompts enable trigger prompts_updated_at;

-- Skills crawled from GitHub came in without a description: the crawler kept it on the post only.
update public.skills s
set description = left(btrim(p.params->>'description'), 2000)
from public.prompts p
join public.prompt_skills ps on ps.prompt_id = p.id
where ps.skill_id = s.id
  and p.source_url = s.url
  and coalesce(btrim(s.description), '') = ''
  and coalesce(btrim(p.params->>'description'), '') <> '';
