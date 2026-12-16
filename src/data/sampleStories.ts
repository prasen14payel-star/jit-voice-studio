import type { OutputLanguage } from '../types/studio';

export interface SampleStory {
  id: string;
  label: string;
  language: OutputLanguage;
  text: string;
}

export const SAMPLE_STORIES: SampleStory[] = [
  {
    id: 'bn-rain-mystery',
    label: 'Bengali Rain Mystery',
    language: 'bn',
    text: `বাইরে তখন ঝমঝম করে বৃষ্টি পড়ছে, আর হঠাৎ আকাশ চিরে বাজ পড়ল। পুরনো বাড়ির কাঠের দরজায় কে যেন কড়া নাড়ল।

ছোট্ট তাতাই ভয়ে কাঁপতে কাঁপতে দাদুকে জড়িয়ে ধরে বলল, "দাদু, বাইরে অন্ধকারে ওটা কে? আমার খুব ভয় করছে!"

দাদু লাঠি হাতে এগিয়ে গিয়ে ভারী গলায় বললেন, "ভয় পাসনে দাদুভাই, আমি দেখছি। কে ওখানে?"

দরজা ক্যাঁচ করে খুলতেই বাইরে থেকে কাকভেজা রোহন হেসে উঠল। "আরে দাদু, আমি রোহন! বৃষ্টির মধ্যে সাইকেলের চাকা পাংচার হয়ে গেল।"

দিদি রিনা ভেতর থেকে রেগে চিৎকার করে বলল, "তুমি সবসময় এইরকম ঝড়ের রাতে বেরোও কেন? পুরো ঘরটা ভিজিয়ে দিলে তো!"

রোহন লাজুক হেসে আস্তে আস্তে বলল, "রাগ করিস না বোন, আর এমন হবে না।"`,
  },
  {
    id: 'hi-station-reunion',
    label: 'Hindi Monsoon Drama',
    language: 'hi',
    text: `तेज आंधी और बारिश के बीच पुराने रेलवे स्टेशन के बाहर पानी बहने की आवाज आ रही थी।

नन्ही मीरा ने रोते हुए अपनी दादी से कहा, "दादी, पापा की ट्रेन अभी तक क्यों नहीं आई? मुझे बहुत डर लग रहा है।"

दादी ने उसे गले लगाते हुए शांत स्वर में कहा, "रो मत बिटिया, बारिश की वजह से गाड़ी थोड़ी देर से आ रही होगी।"

तभी दरवाजा जोर से खुला और कदमों की आहट के साथ अमन अंदर आया। गुस्से से उसने कहा, "स्टेशन पर कोई बताने वाला ही नहीं है कि ट्रेन कब आएगी! क्या बेवकूफी है!"

तभी प्लेटफॉर्म से हंसते हुए पिताजी आ गए। "अरे अमन, गुस्सा छोड़ो! मैं यहीं हूँ।" मीरा खुशी से खिलखिला उठी और अमन शर्मा कर मुस्कुरा दिया।`,
  },
  {
    id: 'en-jit-podcast',
    label: 'English Mystery & Host',
    language: 'en',
    text: `Rain tapped relentlessly against the studio window as the clock struck midnight. Heavy footsteps echoed down the wooden corridor, stopping right outside the locked archive room.

Little Leo whispered nervously, "Grandpa, did you hear that? Something just moved behind the door!"

Grandpa Arthur steadied his lantern and spoke calmly, "Stay behind me, Leo. Let us open the door and see for ourselves."

The heavy oak door creaked open. Standing in the hallway was Maya, holding an umbrella and laughing cheerfully. "Surprise! Did I scare you both? That damn wind nearly blew my umbrella away!"

Arthur chuckled softly while Leo sighed with relief. "You really got us this time, Maya," Arthur laughed warmly.`,
  },
];
