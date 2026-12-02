import importlib.util, unittest
from pathlib import Path
p=Path(__file__).resolve().parents[1]/'scripts'/'align_vtt.py'
class CaptionAlignment(unittest.TestCase):
 def module(self):
  self.assertTrue(p.exists(),'caption alignment importer missing')
  s=importlib.util.spec_from_file_location('align_vtt',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
 def test_repeated_lyrics_keep_distinct_times_and_milliseconds(self):
  m=self.module();d={'videoId':'abcdefghijk','lines':[{'thai':'ใจ'},{'thai':'ใจ'}]};v='WEBVTT\nLanguage: th\n\n00:00:01.125 --> 00:00:02.500\nใจ\n\n00:00:05.250 --> 00:00:06.900\nใจ\n';m.align(d,v,'abcdefghijk',set());self.assertEqual(d['lines'][1]['start'],5.25);self.assertEqual(d['lines'][0]['end'],2.5)
 def test_mismatch_requires_explicit_review(self):
  m=self.module();d={'videoId':'abcdefghijk','lines':[{'thai':'จะรัก'}]};v='WEBVTT\nLanguage: th\n\n00:00:01.000 --> 00:00:02.000\nรัก\n'
  with self.assertRaises(ValueError):m.align(d,v,'abcdefghijk',set())
  m.align(d,v,'abcdefghijk',{1});self.assertEqual(d['lines'][0]['thai'],'จะรัก');self.assertIn('รัก',d['lines'][0]['note'])
 def test_wrong_video_or_language_is_rejected(self):
  m=self.module()
  with self.assertRaises(ValueError):m.align({'videoId':'abcdefghijk','lines':[]},'WEBVTT\nLanguage: en\n','different11',set())
if __name__=='__main__':unittest.main()
